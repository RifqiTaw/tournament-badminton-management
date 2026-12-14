import { z } from 'zod';

import { entityIdSchema, isoDateTimeSchema } from './common/primitives.js';
import { matchStatusSchema, setStatusSchema } from './enums.js';
import { serviceStateSchema } from './resources/match.js';

export const realtimeSubscriptionSchema = z.discriminatedUnion('scope', [
  z.object({ scope: z.literal('TOURNAMENT'), id: entityIdSchema }),
  z.object({ scope: z.literal('CATEGORY'), id: entityIdSchema }),
  z.object({ scope: z.literal('MATCH'), id: entityIdSchema }),
]);

export type RealtimeSubscription = z.infer<typeof realtimeSubscriptionSchema>;

const eventBaseSchema = z.object({
  version: z.literal(1),
  occurredAt: isoDateTimeSchema,
});

export const realtimeMatchScoreSchema = z.object({
  status: matchStatusSchema,
  courtId: entityIdSchema.nullable(),
  homeSetsWon: z.number().int().nonnegative(),
  awaySetsWon: z.number().int().nonnegative(),
  winnerTeamId: entityIdSchema.nullable(),
  updatedAt: isoDateTimeSchema,
  /** A relay's points are not in `sets`: read the match for them. */
  relay: z.boolean().optional(),
  sets: z.array(z.object({
    setNumber: z.number().int().positive(),
    homeScore: z.number().int().nonnegative(),
    awayScore: z.number().int().nonnegative(),
    status: setStatusSchema,
    serviceState: serviceStateSchema.nullable().optional(),
  })),
});
export type RealtimeMatchScore = z.infer<typeof realtimeMatchScoreSchema>;

export const realtimeChangeEventSchema = z.discriminatedUnion('type', [
  eventBaseSchema.extend({
    type: z.literal('tournament.changed'),
    tournamentId: entityIdSchema,
  }),
  eventBaseSchema.extend({
    type: z.literal('category.changed'),
    tournamentId: entityIdSchema,
    categoryId: entityIdSchema,
  }),
  eventBaseSchema.extend({
    type: z.literal('match.changed'),
    tournamentId: entityIdSchema,
    categoryId: entityIdSchema,
    matchId: entityIdSchema,
    revision: z.number().int().nonnegative(),
    /**
     * The score as of `revision`, so a screen can show it at once instead of asking
     * for the match again (one round trip less: what court monitors rely on). Older
     * servers omit it; clients then refetch.
     */
    score: realtimeMatchScoreSchema.optional(),
  }),
]);

export type RealtimeChangeEvent = z.infer<typeof realtimeChangeEventSchema>;

export const realtimeSubscriptionAckSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true) }),
  z.object({
    ok: z.literal(false),
    error: z.object({
      code: z.enum(['UNAUTHORIZED', 'FORBIDDEN', 'NOT_FOUND', 'INVALID_SUBSCRIPTION']),
      message: z.string().min(1),
    }),
  }),
]);

export type RealtimeSubscriptionAck = z.infer<typeof realtimeSubscriptionAckSchema>;

/**
 * How many people have a tournament's public pages open right now: anonymous realtime
 * connections following it, one per open tab. Signed-in screens (admins, referees, court
 * monitors) are not counted. Pushed to every connection following the tournament.
 */
export const realtimeViewersSchema = z.object({
  tournamentId: entityIdSchema,
  count: z.number().int().nonnegative(),
});
export type RealtimeViewers = z.infer<typeof realtimeViewersSchema>;

/** `GET /admin/tournaments/:id/viewers`. */
export const tournamentViewersSchema = z.object({ count: z.number().int().nonnegative() });
export type TournamentViewers = z.infer<typeof tournamentViewersSchema>;

export const REALTIME_VIEWERS_EVENT = 'viewers:count' as const;
export const REALTIME_CHANGE_EVENT = 'resource:changed' as const;
export const REALTIME_SUBSCRIBE_EVENT = 'room:subscribe' as const;
export const REALTIME_UNSUBSCRIBE_EVENT = 'room:unsubscribe' as const;

/** The room of every connection following a tournament, whatever page it is on. */
export function realtimeViewersRoomName(tournamentId: string): string {
  return `viewers:${tournamentId}`;
}

export function realtimeRoomName(subscription: RealtimeSubscription): string {
  return `${subscription.scope.toLowerCase()}:${subscription.id}`;
}

/**
 * The answer to a signed-in screen that follows changes by asking, instead of holding a
 * realtime connection: the change events it has not seen yet, the same ones the socket
 * would have delivered.
 *
 * `reset` means the screen may have missed some (the server restarted, or the screen was
 * away longer than the server remembers): reload what is shown, as after a reconnect.
 */
export const realtimePulseSchema = z.object({
  /** Changes with every server start; a cursor from another boot is not comparable. */
  boot: z.string().min(1),
  /** The newest event so far: send it back as `after` next time. */
  seq: z.number().int().min(0),
  reset: z.boolean(),
  events: z.array(realtimeChangeEventSchema),
});
export type RealtimePulse = z.infer<typeof realtimePulseSchema>;
