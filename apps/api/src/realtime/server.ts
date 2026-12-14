import {
  REALTIME_CHANGE_EVENT,
  REALTIME_SUBSCRIBE_EVENT,
  REALTIME_UNSUBSCRIBE_EVENT,
  REALTIME_VIEWERS_EVENT,
  realtimeRoomName,
  realtimeViewersRoomName,
  serviceStateSchema,
  realtimeSubscriptionSchema,
  type RealtimeChangeEvent,
  type RealtimeSubscription,
  type RealtimeSubscriptionAck,
  type RealtimeViewers,
} from '@tournament/contracts';
import { matches, matchSets, relayStates } from '@tournament/database';
import { asc, eq } from 'drizzle-orm';
import { Server } from 'socket.io';

import type { AuthService } from '../application/auth-service.js';
import type { ApplicationContext, Principal } from '../application/context.js';
import type { RealtimePublisher } from '../application/realtime-publisher.js';
import type { RealtimeFeed } from './feed.js';
import { getMembershipRole, resolveCommunityId } from '../application/tenant-access.js';
import { createViewerCounter, type ViewerCounter } from './viewers.js';

/** Viewer counts go out at most this often per tournament: a crowd arriving is one update, not hundreds. */
const VIEWERS_FLUSH_MS = 3_000;

interface ClientToServerEvents {
  [REALTIME_SUBSCRIBE_EVENT]: (
    subscription: unknown,
    acknowledge?: (response: RealtimeSubscriptionAck) => void,
  ) => void;
  [REALTIME_UNSUBSCRIBE_EVENT]: (subscription: unknown) => void;
}

interface ServerToClientEvents {
  [REALTIME_CHANGE_EVENT]: (event: RealtimeChangeEvent) => void;
  [REALTIME_VIEWERS_EVENT]: (viewers: RealtimeViewers) => void;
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

async function authorize(
  context: ApplicationContext,
  principal: Principal | null,
  subscription: RealtimeSubscription,
): Promise<{ permission: 'ALLOWED' | 'FORBIDDEN' | 'NOT_FOUND'; tournamentId?: string }> {
  const scope = await resolveScope(context, subscription);
  if (scope === undefined) return { permission: 'NOT_FOUND' };
  return { permission: await canFollow(context, principal, scope.tournamentId), tournamentId: scope.tournamentId };
}

async function canFollow(
  context: ApplicationContext,
  principal: Principal | null,
  tournamentId: string,
): Promise<'ALLOWED' | 'FORBIDDEN' | 'NOT_FOUND'> {
  const scope = { tournamentId };
  // Any member of the owning community — admins, and the shared court-phone account —
  // follows its tournaments live, published or not.
  if (principal !== null) {
    const communityId = await resolveCommunityId(context.db, 'tournament', scope.tournamentId);
    if (communityId !== undefined && await getMembershipRole(context.db, principal.id, communityId) !== undefined) return 'ALLOWED';
  }

  const tournament = await context.db.query.tournaments.findFirst({
    where: (table, operators) => operators.eq(table.id, scope.tournamentId),
  });
  return tournament?.publishedAt !== null && tournament?.publishedAt !== undefined ? 'ALLOWED' : 'FORBIDDEN';
}

/** Whether this person may follow a tournament's changes (a member of its community, or it is published). */
export async function mayFollowTournament(context: ApplicationContext, principal: Principal | null, tournamentId: string): Promise<boolean> {
  return (await authorize(context, principal, { scope: 'TOURNAMENT', id: tournamentId })).permission === 'ALLOWED';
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
  viewers: ViewerCounter = createViewerCounter(),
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

  // Tournaments whose viewer count changed since the last update went out.
  const changed = new Set<string>();
  let flush: ReturnType<typeof setTimeout> | undefined;
  const viewersChanged = (tournamentId: string) => {
    changed.add(tournamentId);
    if (flush !== undefined) return;
    flush = setTimeout(() => {
      flush = undefined;
      for (const id of changed) io.to(realtimeViewersRoomName(id)).emit(REALTIME_VIEWERS_EVENT, { tournamentId: id, count: viewers.count(id) });
      changed.clear();
    }, VIEWERS_FLUSH_MS);
    flush.unref?.();
  };

  io.on('connection', (socket) => {
    const counted = socket.data.principal === null;
    socket.on('disconnect', () => {
      for (const tournamentId of viewers.drop(socket.id)) if (counted) viewersChanged(tournamentId);
    });

    socket.on(REALTIME_SUBSCRIBE_EVENT, async (candidate, acknowledge = () => undefined) => {
      const parsed = realtimeSubscriptionSchema.safeParse(candidate);
      if (!parsed.success) {
        acknowledge(rejected('INVALID_SUBSCRIPTION', 'The realtime subscription is invalid'));
        return;
      }
      try {
        const { permission, tournamentId } = await authorize(context, socket.data.principal, parsed.data);
        if (permission !== 'ALLOWED' || tournamentId === undefined) {
          acknowledge(rejected(permission === 'ALLOWED' ? 'NOT_FOUND' : permission, permission === 'FORBIDDEN' ? 'This room is not available to the current user' : 'Data yang diminta tidak ditemukan'));
          return;
        }
        if (!socket.connected) return;
        const room = realtimeRoomName(parsed.data);
        await socket.join(room);
        if (viewers.join(socket.id, room, tournamentId, counted)) {
          await socket.join(realtimeViewersRoomName(tournamentId));
          if (counted) viewersChanged(tournamentId);
        }
        acknowledge({ ok: true });
        // The count as it stands, at once; later changes arrive with everyone else's.
        socket.emit(REALTIME_VIEWERS_EVENT, { tournamentId, count: viewers.count(tournamentId) });
      } catch {
        acknowledge(rejected('FORBIDDEN', 'The room subscription could not be authorized'));
      }
    });

    socket.on(REALTIME_UNSUBSCRIBE_EVENT, async (candidate) => {
      const parsed = realtimeSubscriptionSchema.safeParse(candidate);
      if (!parsed.success) return;
      const room = realtimeRoomName(parsed.data);
      await socket.leave(room);
      const left = viewers.leave(socket.id, room);
      if (left !== undefined) {
        await socket.leave(realtimeViewersRoomName(left));
        if (counted) viewersChanged(left);
      }
    });
  });

  return io;
}

export function createSocketRealtimePublisher(
  io: RealtimeServer,
  context: Pick<ApplicationContext, 'db' | 'now'>,
  /** Also records every event, for screens that ask for changes instead of holding a connection. */
  feed?: RealtimeFeed,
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
      feed?.push(event);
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
      feed?.push(event);
    }),
    matchChanged: (matchId) => safely(async () => {
      const match = await context.db.query.matches.findFirst({
        where: (table, operators) => operators.eq(table.id, matchId),
      });
      if (match === undefined) return;
      // The score is a shortcut; should reading it fail, the event still goes out and
      // screens fall back to refetching the match.
      // A relay has no games; its event says so, and screens read the match for the points.
      const relay = await (async () => {
        const rows = await context.db.select({ matchId: relayStates.matchId }).from(relayStates).where(eq(relayStates.matchId, matchId));
        return rows.length > 0;
      })().catch(() => false);
      const sets = await context.db
        .select({ setNumber: matchSets.setNumber, homeScore: matchSets.homeScore, awayScore: matchSets.awayScore, status: matchSets.status, serviceState: matchSets.serviceState })
        .from(matchSets)
        .where(eq(matchSets.matchId, matchId))
        .orderBy(asc(matchSets.setNumber))
        .catch(() => null);
      const event: RealtimeChangeEvent = {
        version: 1,
        type: 'match.changed',
        tournamentId: match.tournamentId,
        categoryId: match.categoryId,
        matchId,
        revision: match.revision,
        occurredAt: context.now().toISOString(),
        // The score travels with the event, so watching screens skip a refetch.
        ...(sets === null ? {} : {
          score: {
            status: match.status,
            courtId: match.courtId,
            homeSetsWon: match.homeSetsWon,
            awaySetsWon: match.awaySetsWon,
            winnerTeamId: match.winnerTeamId,
            updatedAt: new Date(match.updatedAt).toISOString(),
            ...(relay ? { relay: true } : {}),
            sets: sets.map((set) => ({ ...set, serviceState: serviceStateSchema.nullable().parse(set.serviceState ?? null) })),
          },
        }),
      };
      io.to(realtimeRoomName({ scope: 'TOURNAMENT', id: match.tournamentId }))
        .to(realtimeRoomName({ scope: 'CATEGORY', id: match.categoryId }))
        .to(realtimeRoomName({ scope: 'MATCH', id: matchId }))
        .emit(REALTIME_CHANGE_EVENT, event);
      feed?.push(event);
    }),
  };
}
