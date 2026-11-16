import { z } from 'zod';
import {
  countSchema,
  entityIdSchema,
  nonEmptyTextSchema,
  positiveIntSchema,
  reasonSchema,
} from '../common/primitives.js';
import { bracketSectionSchema, slotSourceTypeSchema } from '../enums.js';
import { byePolicySchema, seedingStrategySchema } from './configuration.js';
import { matchSummarySchema } from './match.js';

/**
 * Bracket resources (knockout-rules.md, api-design.md §5.7).
 *
 * The bracket is a static tree of slots wired at creation time; occupancy is derived
 * and must always be reproducible by replaying terminal matches (ADR-007).
 */

export const bracketSlotSchema = z.object({
  id: entityIdSchema,
  roundNumber: positiveIntSchema,
  /** 1-based position within the round. */
  slotIndex: positiveIntSchema,
  section: bracketSectionSchema,
  teamId: entityIdSchema.nullable(),
  sourceType: slotSourceTypeSchema,
  /** Where the occupant came from: a group rank, or a feeding match. */
  sourceRef: z.record(z.string(), z.unknown()).nullable(),
  /** The slot this slot's winner advances into. Null only for the champion slot. */
  feedsIntoSlotId: entityIdSchema.nullable(),
  isBye: z.boolean(),
  seedNumber: positiveIntSchema.nullable(),
});
export type BracketSlot = z.infer<typeof bracketSlotSchema>;

export const bracketRoundSchema = z.object({
  roundNumber: positiveIntSchema,
  name: nonEmptyTextSchema,
  section: bracketSectionSchema,
  /** Teams entering this round: `size / 2^(roundNumber - 1)`. */
  slotCount: positiveIntSchema,
  /** False for the terminal champion round, which holds a result rather than a fixture. */
  hasMatches: z.boolean(),
});
export type BracketRound = z.infer<typeof bracketRoundSchema>;

export const bracketSchema = z.object({
  id: entityIdSchema,
  stageId: entityIdSchema,
  /** Always a power of two. */
  size: positiveIntSchema,
  /** Playing rounds only: `log2(size)`. The champion round is not counted. */
  roundCount: positiveIntSchema,
  seedingStrategy: seedingStrategySchema,
  thirdPlaceMatch: z.boolean(),
  rounds: z.array(bracketRoundSchema),
  slots: z.array(bracketSlotSchema),
});
export type Bracket = z.infer<typeof bracketSchema>;

/** `GET /public/categories/:id/bracket` — the tree plus the matches that fill it. */
export const bracketViewSchema = z.object({
  categoryId: entityIdSchema,
  bracket: bracketSchema,
  matches: z.array(matchSummarySchema),
  championTeamId: entityIdSchema.nullable(),
});
export type BracketView = z.infer<typeof bracketViewSchema>;

/**
 * `POST /admin/stages/:id/bracket/preview` and `.../generate`.
 *
 * Preview is a dry run that persists nothing; generate creates and seeds the bracket.
 */
export const generateBracketRequestSchema = z.object({
  /** Overrides the configured strategy for this bracket only. */
  seedingStrategy: seedingStrategySchema.optional(),
  /** Required when the strategy is MANUAL: slot index -> team id. */
  manualPlacement: z.record(z.string(), entityIdSchema).optional(),
  /** Overrides the configured bye policy for this bracket only. */
  byePolicy: byePolicySchema.optional(),
  /** Required when the bye policy is MANUAL: exactly one team per bye. */
  byeTeamIds: z.array(entityIdSchema).optional(),
  /** Overrides the tournament draw seed; recorded so the result stays reproducible. */
  drawSeed: z.number().int().min(0).optional(),
});
export type GenerateBracketRequest = z.infer<typeof generateBracketRequestSchema>;

/** What a bracket preview reports before anything is committed. */
export const bracketPreviewSchema = z.object({
  size: positiveIntSchema,
  roundCount: positiveIntSchema,
  byeCount: countSchema,
  firstRoundPairings: z.array(
    z.object({
      slotIndexA: positiveIntSchema,
      slotIndexB: positiveIntSchema,
      /** Null means the position is a bye. */
      teamIdA: entityIdSchema.nullable(),
      teamIdB: entityIdSchema.nullable(),
    }),
  ),
  warnings: z.array(z.string()),
});
export type BracketPreview = z.infer<typeof bracketPreviewSchema>;

/** `PATCH /admin/bracket-slots/:id` — manual slot assignment, MANUAL seeding only. */
export const updateBracketSlotRequestSchema = z.object({
  teamId: entityIdSchema.nullable(),
  reason: reasonSchema,
});
export type UpdateBracketSlotRequest = z.infer<typeof updateBracketSlotRequestSchema>;

/** `POST /admin/brackets/:id/recompute` — rebuild propagation from match results. */
export const recomputeBracketRequestSchema = z.object({
  reason: reasonSchema.optional(),
});
export type RecomputeBracketRequest = z.infer<typeof recomputeBracketRequestSchema>;
