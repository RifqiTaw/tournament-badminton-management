import { z } from 'zod';
import {
  countSchema,
  entityIdSchema,
  isoDateTimeSchema,
  nonEmptyTextSchema,
  positiveIntSchema,
  reasonSchema,
} from '../common/primitives.js';
import { assignmentMethodSchema, stageStatusSchema, stageTypeSchema } from '../enums.js';
import { drawMethodSchema, tournamentConfigurationSchema } from './configuration.js';

/**
 * Stage, draw and group-structure resources (api-design.md §5.6).
 */

export const stageSchema = z.object({
  id: entityIdSchema,
  categoryId: entityIdSchema,
  sequence: positiveIntSchema,
  name: nonEmptyTextSchema,
  type: stageTypeSchema,
  status: stageStatusSchema,
  activatedAt: isoDateTimeSchema.nullable(),
  completedAt: isoDateTimeSchema.nullable(),
});
export type Stage = z.infer<typeof stageSchema>;

/**
 * The admin projection exposes the frozen configuration snapshot, which is what the
 * stage has actually been operating under since activation (ADR-004).
 */
export const adminStageSchema = stageSchema.extend({
  configSnapshot: tournamentConfigurationSchema.nullable(),
});
export type AdminStage = z.infer<typeof adminStageSchema>;

/** `POST /admin/categories/:id/stages` — create the stage plan from the configuration. */
export const createStagePlanRequestSchema = z.object({
  /** Omitted means derive the plan from the category's effective configuration. */
  stages: z
    .array(
      z.object({
        sequence: positiveIntSchema,
        name: nonEmptyTextSchema.max(120),
        type: stageTypeSchema,
      }),
    )
    .min(1)
    .refine(
      (stages) => new Set(stages.map((stage) => stage.sequence)).size === stages.length,
      { message: 'Urutan babak tidak boleh sama' },
    )
    .optional(),
});
export type CreateStagePlanRequest = z.infer<typeof createStagePlanRequestSchema>;

/** `POST /admin/stages/:id/reset` — destructive and audited. */
export const resetStageRequestSchema = z.object({
  reason: reasonSchema,
  /** Required when the stage already has completed matches. */
  force: z.boolean().default(false),
});
export type ResetStageRequest = z.infer<typeof resetStageRequestSchema>;

// ---------------------------------------------------------------------------
// Group structure
// ---------------------------------------------------------------------------

export const groupMembershipSchema = z.object({
  teamId: entityIdSchema,
  position: positiveIntSchema,
  assignmentMethod: assignmentMethodSchema,
});
export type GroupMembership = z.infer<typeof groupMembershipSchema>;

export const groupSchema = z.object({
  id: entityIdSchema,
  stageId: entityIdSchema,
  name: nonEmptyTextSchema,
  displayOrder: countSchema,
  status: z.enum(['PENDING', 'IN_PROGRESS', 'COMPLETED']),
  memberships: z.array(groupMembershipSchema),
});
export type Group = z.infer<typeof groupSchema>;

/**
 * `POST /admin/stages/:id/activate` and `POST /admin/stages/:id/preview-draw`.
 *
 * Both take the same body; preview is a dry run that persists nothing.
 */
export const executeDrawRequestSchema = z.object({
  /**
   * Overrides the tournament draw seed for this draw only. Recorded either way, so
   * the result stays reproducible (ADR-009).
   */
  drawSeed: z.number().int().min(0).optional(),
  /**
   * Overrides the configured draw method for this draw only — e.g. an organiser who
   * arranges the groups by hand sends `MANUAL` with a placement, while the category
   * configuration keeps its default method. Mirrors `seedingStrategy` on brackets.
   */
  method: drawMethodSchema.optional(),
  /** Required when the effective draw method is MANUAL: team id -> 0-based group index. */
  manualPlacement: z.record(entityIdSchema, countSchema).optional(),
});
export type ExecuteDrawRequest = z.infer<typeof executeDrawRequestSchema>;

export const drawWarningSchema = z.object({
  code: z.enum(['CLUB_SEPARATION_NOT_SATISFIED', 'UNEQUAL_GROUP_SIZES']),
  message: z.string(),
});

/** The result of a draw, whether previewed or executed. */
export const drawResultSchema = z.object({
  seed: z.number().int().min(0),
  groups: z.array(
    z.object({
      name: nonEmptyTextSchema,
      displayOrder: countSchema,
      members: z.array(groupMembershipSchema),
    }),
  ),
  warnings: z.array(drawWarningSchema),
});
export type DrawResult = z.infer<typeof drawResultSchema>;

/**
 * `PATCH /admin/groups/:groupId/memberships` — manual placement or replacement.
 *
 * Positions must be unique and contiguous from 1: the fixture generator is driven by
 * position, and a gap would make the schedule unbuildable.
 */
export const updateGroupMembershipsRequestSchema = z.object({
  memberships: z
    .array(
      z.object({
        teamId: entityIdSchema,
        position: positiveIntSchema,
      }),
    )
    .min(2, 'Satu grup butuh minimal dua tim')
    .refine(
      (entries) => new Set(entries.map((entry) => entry.teamId)).size === entries.length,
      { message: 'Satu tim hanya boleh muncul sekali dalam grup' },
    )
    .refine(
      (entries) => {
        const positions = entries.map((entry) => entry.position).sort((a, b) => a - b);
        return positions.every((position, index) => position === index + 1);
      },
      { message: 'Posisi harus unik dan berurutan mulai dari 1' },
    ),
  reason: reasonSchema.optional(),
});
export type UpdateGroupMembershipsRequest = z.infer<
  typeof updateGroupMembershipsRequestSchema
>;

/**
 * `PUT /admin/stages/:id/fixture-order` — the order group fixtures are played in, for a
 * stage whose configuration orders fixtures manually. Every fixture of the stage, each
 * once; the schedule (and auto-scheduling) follows this order.
 */
export const reorderGroupFixturesRequestSchema = z.object({
  matchIds: z
    .array(entityIdSchema)
    .min(1, 'Urutan pertandingan kosong')
    .refine((ids) => new Set(ids).size === ids.length, { message: 'Satu pertandingan hanya boleh muncul sekali' }),
});
export type ReorderGroupFixturesRequest = z.infer<typeof reorderGroupFixturesRequestSchema>;
