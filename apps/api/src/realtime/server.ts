import {
  REALTIME_CHANGE_EVENT,
  REALTIME_SUBSCRIBE_EVENT,
  REALTIME_UNSUBSCRIBE_EVENT,
  realtimeRoomName,
  realtimeSubscriptionSchema,
  type RealtimeChangeEvent,
  type RealtimeSubscription,
  type RealtimeSubscriptionAck,
} from '@tournament/contracts';
import {
  matches,
  scorerAssignments,
} from '@tournament/database';
import { and, eq, isNull, or } from 'drizzle-orm';
import { Server } from 'socket.io';

import type { AuthService } from '../application/auth-service.js';
import type { ApplicationContext, Principal } from '../application/context.js';
import type { RealtimePublisher } from '../application/realtime-publisher.js';
import { hasCommunityAdminAccess, resolveCommunityId } from '../application/tenant-access.js';

interface ClientToServerEvents {
  [REALTIME_SUBSCRIBE_EVENT]: (
    subscription: unknown,
    acknowledge?: (response: RealtimeSubscriptionAck) => void,
  ) => void;
  [REALTIME_UNSUBSCRIBE_EVENT]: (subscription: unknown) => void;
}

interface ServerToClientEvents {
  [REALTIME_CHANGE_EVENT]: (event: RealtimeChangeEvent) => void;
}

interface SocketData {
  principal: Principal | null;
}

export type RealtimeServer = Server<ClientToServerEvents, ServerToClientEvents, object, SocketData>;

function tokenFromHandshake(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

async function resolveScope(
  context: ApplicationContext,
  subscription: RealtimeSubscription,
): Promise<{ tournamentId: string; categoryId?: string; match?: typeof matches.$inferSelect } | undefined> {
  if (subscription.scope === 'TOURNAMENT') {
    const row = await context.db.query.tournaments.findFirst({
      where: (table, operators) => operators.eq(table.id, subscription.id),
    });
    return row === undefined ? undefined : { tournamentId: row.id };
  }
  if (subscription.scope === 'CATEGORY') {
    const row = await context.db.query.tournamentCategories.findFirst({
      where: (table, operators) => operators.eq(table.id, subscription.id),
    });
    return row === undefined ? undefined : { tournamentId: row.tournamentId, categoryId: row.id };
  }
  const match = await context.db.query.matches.findFirst({
    where: (table, operators) => operators.eq(table.id, subscription.id),
  });
  return match === undefined
    ? undefined
    : { tournamentId: match.tournamentId, categoryId: match.categoryId, match };
}

async function canSubscribe(
  context: ApplicationContext,
  principal: Principal | null,
  subscription: RealtimeSubscription,
): Promise<'ALLOWED' | 'FORBIDDEN' | 'NOT_FOUND'> {
  const scope = await resolveScope(context, subscription);
  if (scope === undefined) return 'NOT_FOUND';
  if (principal !== null) {
    const communityId = await resolveCommunityId(context.db, 'tournament', scope.tournamentId);
    if (communityId !== undefined && await hasCommunityAdminAccess(context.db, principal.id, communityId)) return 'ALLOWED';
  }

  const tournament = await context.db.query.tournaments.findFirst({
    where: (table, operators) => operators.eq(table.id, scope.tournamentId),
  });
  if (tournament?.publishedAt !== null && tournament?.publishedAt !== undefined) return 'ALLOWED';
  if (principal === null || subscription.scope !== 'MATCH' || scope.match === undefined) return 'FORBIDDEN';

  if (scope.match.assignedScorerId === principal.id) return 'ALLOWED';
  const assignment = await context.db
    .select({ id: scorerAssignments.id })
    .from(scorerAssignments)
    .where(and(
      eq(scorerAssignments.userId, principal.id),
      eq(scorerAssignments.tournamentId, scope.tournamentId),
      or(
        and(isNull(scorerAssignments.categoryId), isNull(scorerAssignments.courtId)),
        eq(scorerAssignments.categoryId, scope.match.categoryId),
        ...(scope.match.courtId === null ? [] : [eq(scorerAssignments.courtId, scope.match.courtId)]),
      ),
    ))
    .limit(1);
  return assignment.length > 0 ? 'ALLOWED' : 'FORBIDDEN';
}

function rejected(code: 'FORBIDDEN' | 'NOT_FOUND' | 'INVALID_SUBSCRIPTION', message: string): RealtimeSubscriptionAck {
  return { ok: false, error: { code, message } };
}

/**
 * Builds the Socket.IO server but does not attach it to an `http.Server`. Engine.io's
 * `attach()` captures whatever `request` listeners already exist on the server as its
 * fallback chain for paths it doesn't own; if Express is attached to the same server
 * afterwards via a separate `httpServer.on('request', app)`, it runs as an entirely
 * independent listener instead — both then try to write a response to every request,
 * including Socket.IO's own handshake requests, which crashes with
 * `ERR_HTTP_HEADERS_SENT`. Callers must attach Express to the `http.Server` first and
 * only then call `.attach(httpServer)` on the server this returns.
 */
export function createRealtimeServer(
  context: ApplicationContext,
  auth: AuthService,
): RealtimeServer {
  const io: RealtimeServer = new Server({
    path: context.config.SOCKET_PATH,
    cors: {
      origin: context.config.CORS_ORIGIN.split(',').map((origin) => origin.trim()),
      credentials: true,
    },
  });

  io.use(async (socket, next) => {
    const token = tokenFromHandshake(socket.handshake.auth['accessToken']);
    if (token === undefined) {
      socket.data.principal = null;
      next();
      return;
    }
    try {
      socket.data.principal = await auth.authenticate(token);
      next();
    } catch {
      next(new Error('UNAUTHORIZED'));
    }
  });

  io.on('connection', (socket) => {
    socket.on(REALTIME_SUBSCRIBE_EVENT, async (candidate, acknowledge = () => undefined) => {
      const parsed = realtimeSubscriptionSchema.safeParse(candidate);
      if (!parsed.success) {
        acknowledge(rejected('INVALID_SUBSCRIPTION', 'The realtime subscription is invalid'));
        return;
      }
      try {
        const permission = await canSubscribe(context, socket.data.principal, parsed.data);
        if (permission !== 'ALLOWED') {
          acknowledge(rejected(permission, permission === 'NOT_FOUND' ? 'The requested resource was not found' : 'This room is not available to the current user'));
          return;
        }
        await socket.join(realtimeRoomName(parsed.data));
        acknowledge({ ok: true });
      } catch {
        acknowledge(rejected('FORBIDDEN', 'The room subscription could not be authorized'));
      }
    });

    socket.on(REALTIME_UNSUBSCRIBE_EVENT, async (candidate) => {
      const parsed = realtimeSubscriptionSchema.safeParse(candidate);
      if (parsed.success) await socket.leave(realtimeRoomName(parsed.data));
    });
  });

  return io;
}

export function createSocketRealtimePublisher(
  io: RealtimeServer,
  context: Pick<ApplicationContext, 'db' | 'now'>,
): RealtimePublisher {
  const safely = async (publish: () => Promise<void>): Promise<void> => {
    try {
      await publish();
    } catch (error) {
      console.error('Realtime publication failed', error);
    }
  };

  return {
    tournamentChanged: (tournamentId) => safely(async () => {
      const event: RealtimeChangeEvent = {
        version: 1,
        type: 'tournament.changed',
        tournamentId,
        occurredAt: context.now().toISOString(),
      };
      io.to(realtimeRoomName({ scope: 'TOURNAMENT', id: tournamentId })).emit(REALTIME_CHANGE_EVENT, event);
    }),
    categoryChanged: (categoryId) => safely(async () => {
      const category = await context.db.query.tournamentCategories.findFirst({
        where: (table, operators) => operators.eq(table.id, categoryId),
      });
      if (category === undefined) return;
      const event: RealtimeChangeEvent = {
        version: 1,
        type: 'category.changed',
        tournamentId: category.tournamentId,
        categoryId,
        occurredAt: context.now().toISOString(),
      };
      io.to(realtimeRoomName({ scope: 'TOURNAMENT', id: category.tournamentId }))
        .to(realtimeRoomName({ scope: 'CATEGORY', id: categoryId }))
        .emit(REALTIME_CHANGE_EVENT, event);
    }),
    matchChanged: (matchId) => safely(async () => {
      const match = await context.db.query.matches.findFirst({
        where: (table, operators) => operators.eq(table.id, matchId),
      });
      if (match === undefined) return;
      const event: RealtimeChangeEvent = {
        version: 1,
        type: 'match.changed',
        tournamentId: match.tournamentId,
        categoryId: match.categoryId,
        matchId,
        revision: match.revision,
        occurredAt: context.now().toISOString(),
      };
      io.to(realtimeRoomName({ scope: 'TOURNAMENT', id: match.tournamentId }))
        .to(realtimeRoomName({ scope: 'CATEGORY', id: match.categoryId }))
        .to(realtimeRoomName({ scope: 'MATCH', id: matchId }))
        .emit(REALTIME_CHANGE_EVENT, event);
    }),
  };
}
