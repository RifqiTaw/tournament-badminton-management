import { z } from 'zod';
import type { RelayState as DomainRelayState } from '@tournament/domain';
import type { Expect, Equals } from '../common/type-assert.js';
import { entityIdSchema, revisionSchema } from '../common/primitives.js';
import { serviceStateSchema } from '../common/service-state.js';
import { sideSchema } from '../enums.js';
import { genderSchema } from './player.js';
import { relaySegmentKindSchema } from './rubber.js';

const score = z.number().int().min(0).max(2147483647);
const turn = z.number().int().min(0).max(2).nullable();
/**
 * As in an ordinary match, but three a side can be served by a third player. They serve in
 * turn, so `turns` keeps who of each side served last.
 */
export const relayServiceStateSchema = serviceStateSchema.extend({
  playerIndex: z.number().int().min(0).max(2),
  turns: z.object({ home: turn, away: turn }).optional(),
});
export type RelayServiceState = z.infer<typeof relayServiceStateSchema>;
export const relayConfigurationSchema = z.object({
  checkpoints: z.array(score.positive()).min(1).refine(
    (values) => values.every((value, index) => index === 0 || value > values[index - 1]!),
    'Relay checkpoints must strictly increase',
  ),
  /** Who plays each segment; absent when every segment is open doubles. */
  segments: z.array(relaySegmentKindSchema).optional(),
});
export type RelayConfiguration = z.infer<typeof relayConfigurationSchema>;
/** One player for a singles segment, two for doubles, three for three a side; which is checked by the domain. */
const lineup = z.array(entityIdSchema).min(1).max(3).refine((ids) => new Set(ids).size === ids.length, 'Players must be distinct');
export const relaySegmentSchema = z.object({
  segmentNumber: z.number().int().positive(),
  homeLineup: lineup,
  awayLineup: lineup,
  homeScore: score,
  awayScore: score,
  /** Who serves in this segment; absent until the referee has said. */
  serviceState: relayServiceStateSchema.nullish(),
});
export type RelaySegment = z.infer<typeof relaySegmentSchema>;
/** Shape only: cumulative continuity, roster eligibility and winners belong to domain. */
export const relayStateSchema = z.object({
  configuration: relayConfigurationSchema,
  status: z.enum(['READY', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']),
  segments: z.array(relaySegmentSchema),
  resultType: z.enum(['NORMAL', 'RETIREMENT', 'WALKOVER']).nullable(),
  winner: sideSchema.nullable(),
  forfeitingSide: sideSchema.nullable(),
});
export type RelayState = z.infer<typeof relayStateSchema>;
/** Separate resource until Phase 12.8 connects relay to existing match projections. */
export const relayMatchStateSchema = z.object({
  matchId: entityIdSchema,
  revision: revisionSchema,
  state: relayStateSchema,
});
export type RelayMatchState = z.infer<typeof relayMatchStateSchema>;
// Readonly domain collections intentionally differ from mutable parsed wire arrays.
export type RelayStatusDriftGuard = Expect<Equals<RelayState['status'], DomainRelayState['status']>>;

export const relayCommandRequestSchema = z.object({
  expectedRevision: revisionSchema,
  command: z.discriminatedUnion('type', [
    z.object({ type: z.literal('START_SEGMENT'), homeLineup: lineup, awayLineup: lineup }),
    z.object({ type: z.literal('POINT'), side: sideSchema, serviceState: relayServiceStateSchema.optional() }),
    z.object({ type: z.literal('CORRECT_SCORE'), segmentNumber: z.number().int().positive(), homeScore: score, awayScore: score, serviceState: relayServiceStateSchema.optional() }),
    z.object({ type: z.literal('SET_SERVICE'), serviceState: relayServiceStateSchema }),
    z.object({ type: z.literal('WALKOVER'), side: sideSchema }),
    z.object({ type: z.literal('RETIRE'), side: sideSchema }),
    z.object({ type: z.literal('CANCEL') }),
  ]),
  reason: z.string().trim().min(1).max(1000).optional(),
}).refine((body) => !['CORRECT_SCORE', 'CANCEL'].includes(body.command.type) || !!body.reason, { message: 'Alasan wajib diisi', path: ['reason'] });
export type RelayCommandRequest = z.infer<typeof relayCommandRequestSchema>;
/** `gradeLabel` is the player's level (e.g. B, C, D), shown beside the name when lineups are picked. */
const rosterPlayer = z.object({ id: entityIdSchema, name: z.string(), gender: genderSchema.nullable().optional(), gradeLabel: z.string().nullable().optional() });
export const relayProjectionSchema = z.object({
  state: relayStateSchema,
  homeScore: score,
  awayScore: score,
  activeSegment: z.number().int().positive().nullable(),
  checkpoint: score.positive().nullable(),
  canScore: z.boolean(),
  canStartSegment: z.boolean(),
  canCorrect: z.boolean(),
  /** `gender` only where the reader may pick lineups (organisers and court phones) and a segment asks for it. */
  rosters: z.object({ home: z.array(rosterPlayer), away: z.array(rosterPlayer) }),
});
export type RelayProjection = z.infer<typeof relayProjectionSchema>;
