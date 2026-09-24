import { z } from 'zod';

import { entityIdSchema, isoDateTimeSchema } from './common/primitives.js';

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

export const REALTIME_CHANGE_EVENT = 'resource:changed' as const;
export const REALTIME_SUBSCRIBE_EVENT = 'room:subscribe' as const;
export const REALTIME_UNSUBSCRIBE_EVENT = 'room:unsubscribe' as const;

export function realtimeRoomName(subscription: RealtimeSubscription): string {
  return `${subscription.scope.toLowerCase()}:${subscription.id}`;
}
