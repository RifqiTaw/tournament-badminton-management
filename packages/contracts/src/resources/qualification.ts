import { z } from 'zod';
import { entityIdSchema, positiveIntSchema } from '../common/primitives.js';
import { domainErrorCodeSchema } from '../errors/codes.js';

/**
 * Qualification resources (knockout-rules.md §3.1, api-design.md §5.7).
 *
 * `GET /admin/categories/:id/qualification` returns either a complete, ordered
 * qualifier list or a structured reason it is blocked. It never returns a
 * partially-valid list, because a caller could then build a bracket from an ambiguous
 * result (standings-and-tiebreakers.md §9).
 */

export const qualifierSchema = z.object({
  teamId: entityIdSchema,
  groupId: entityIdSchema,
  /** Finishing position within the team's own group. */
  groupRank: positiveIntSchema,
  /** 1-based seed in the knockout bracket. */
  seed: positiveIntSchema,
  /** True when the team came in from the rank below the cut-off. */
  viaBestThird: z.boolean(),
});
export type Qualifier = z.infer<typeof qualifierSchema>;

/**
 * A non-blocking warning.
 *
 * `SEED_ORDER_TIE` means two teams could not be separated on the configured metrics,
 * but only their seed order was at stake — not whether they qualify — so the engine
 * fell back to group order rather than blocking
 * (standings-and-tiebreakers.md §7.1).
 */
export const qualificationWarningSchema = z.object({
  code: z.literal('SEED_ORDER_TIE'),
  message: z.string().min(1),
  details: z
    .object({
      rank: positiveIntSchema.optional(),
      teamIds: z.array(entityIdSchema).optional(),
    })
    .optional(),
});
export type QualificationWarning = z.infer<typeof qualificationWarningSchema>;

/** Qualification resolved successfully. */
export const qualificationResolvedSchema = z.object({
  status: z.literal('RESOLVED'),
  qualifiers: z.array(qualifierSchema).min(2),
  warnings: z.array(qualificationWarningSchema),
});

/** Qualification is blocked and needs either more results or a human decision. */
export const qualificationBlockedSchema = z.object({
  status: z.literal('BLOCKED'),
  reason: domainErrorCodeSchema,
  message: z.string().min(1),
  /** Present when an unresolved tie is the cause. */
  blockedBy: z
    .object({
      groupId: entityIdSchema.optional(),
      tieGroupId: z.string().optional(),
      teamIds: z.array(entityIdSchema).optional(),
    })
    .optional(),
});

export const qualificationResultSchema = z.discriminatedUnion('status', [
  qualificationResolvedSchema,
  qualificationBlockedSchema,
]);
export type QualificationResult = z.infer<typeof qualificationResultSchema>;
