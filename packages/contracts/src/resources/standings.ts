import { z } from 'zod';
import {
  countSchema,
  entityIdSchema,
  isoDateTimeSchema,
  positiveIntSchema,
  reasonSchema,
} from '../common/primitives.js';
import {
  qualificationStatusSchema,
  teamStatusSchema,
  tieBreakMethodSchema,
} from '../enums.js';

/**
 * Standings resources (standings-and-tiebreakers.md).
 *
 * Standings are **derived data**: there is no request shape that writes a standings
 * row, and there never will be. The only write here is recording a tie-break
 * decision, which is an *input* to the computation rather than an override of it.
 */

export const standingsRowSchema = z.object({
  teamId: entityIdSchema,
  rank: positiveIntSchema,
  played: countSchema,
  wins: countSchema,
  losses: countSchema,
  setsWon: countSchema,
  setsLost: countSchema,
  setDifference: z.number().int(),
  pointsFor: countSchema,
  pointsAgainst: countSchema,
  pointDifference: z.number().int(),
  matchPoints: z.number().int(),
  walkoversAgainst: countSchema,
  isTied: z.boolean(),
  /** Shared by every team in an unresolved tie; null when the row is not tied. */
  tieGroupId: z.string().nullable(),
  qualificationStatus: qualificationStatusSchema,
  teamStatus: teamStatusSchema,
});
export type StandingsRow = z.infer<typeof standingsRowSchema>;

/** A tie the engine refused to break. */
export const unresolvedTieSchema = z.object({
  tieGroupId: z.string().min(1),
  teamIds: z.array(entityIdSchema).min(2),
  rank: positiveIntSchema,
  /** True when the tie straddles the qualification cut-off and blocks progress. */
  blocksQualification: z.boolean(),
});
export type UnresolvedTie = z.infer<typeof unresolvedTieSchema>;

export const standingsTableSchema = z.object({
  groupId: entityIdSchema,
  groupName: z.string().min(1),
  rows: z.array(standingsRowSchema),
  unresolvedTies: z.array(unresolvedTieSchema),
  isComplete: z.boolean(),
});
export type StandingsTable = z.infer<typeof standingsTableSchema>;

/**
 * `GET /public/categories/:id/standings`
 *
 * `computedAt` is exposed so a client can tell how fresh a cached snapshot is
 * (standings-and-tiebreakers.md §1.2).
 */
export const categoryStandingsSchema = z.object({
  categoryId: entityIdSchema,
  tables: z.array(standingsTableSchema),
  computedAt: isoDateTimeSchema.nullable(),
});
export type CategoryStandings = z.infer<typeof categoryStandingsSchema>;

/**
 * `POST /admin/groups/:groupId/tie-break`
 *
 * Records a `TieBreakDecision`. The ordered list must match the tied block exactly;
 * whether it does is checked by the engine, which owns the tie group identity.
 */
export const recordTieBreakRequestSchema = z.object({
  tieGroupId: z.string().min(1),
  orderedTeamIds: z
    .array(entityIdSchema)
    .min(2, 'Keputusan hasil seri harus mengurutkan minimal dua tim')
    .refine((ids) => new Set(ids).size === ids.length, {
      message: 'Satu tim hanya boleh muncul sekali dalam urutan',
    }),
  method: tieBreakMethodSchema,
  reason: reasonSchema,
});
export type RecordTieBreakRequest = z.infer<typeof recordTieBreakRequestSchema>;

export const tieBreakDecisionSchema = recordTieBreakRequestSchema.extend({
  id: entityIdSchema,
  groupId: entityIdSchema,
  decidedBy: entityIdSchema,
  decidedAt: isoDateTimeSchema,
  /** False once a correction has dissolved the tie the decision resolved. */
  isActive: z.boolean(),
});
export type TieBreakDecision = z.infer<typeof tieBreakDecisionSchema>;
