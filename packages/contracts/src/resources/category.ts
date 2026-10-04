import { z } from 'zod';
import {
  countSchema,
  entityIdSchema,
  nonEmptyTextSchema,
  positiveIntSchema,
} from '../common/primitives.js';
import { categoryStatusSchema, disciplineSchema, tournamentFormatSchema } from '../enums.js';
import { tournamentConfigurationSchema } from './configuration.js';

/**
 * Tournament category resources (api-design.md §5.2).
 *
 * The category is the real unit of competition (ADR-013): groups, stages, brackets,
 * standings and champions all belong to it.
 */

export const categorySummarySchema = z.object({
  id: entityIdSchema,
  tournamentId: entityIdSchema,
  name: nonEmptyTextSchema,
  code: z.string().min(1).max(12),
  discipline: disciplineSchema,
  format: tournamentFormatSchema,
  status: categoryStatusSchema,
  displayOrder: countSchema,
});
export type CategorySummary = z.infer<typeof categorySummarySchema>;

/**
 * A human-readable description of the rules in force.
 *
 * Public responses expose this instead of the raw configuration document
 * (api-design.md §4, Public Projection Rules).
 */
export const formatSummarySchema = z.object({
  /** e.g. "Best of 3 to 21, win by 2, max 30" */
  scoring: z.string().min(1),
  /** e.g. "4 groups of 4, top 2 advance" */
  groupStage: z.string().nullable(),
  /** e.g. "Knockout bracket of 8" */
  knockout: z.string().nullable(),
});
export type FormatSummary = z.infer<typeof formatSummarySchema>;

export const categoryDetailSchema = categorySummarySchema.extend({
  minTeams: positiveIntSchema,
  maxTeams: positiveIntSchema.nullable(),
  confirmedTeams: countSchema,
  formatSummary: formatSummarySchema,
});
export type CategoryDetail = z.infer<typeof categoryDetailSchema>;

/** The admin projection adds the full configuration document. */
export const adminCategoryDetailSchema = categoryDetailSchema.extend({
  /**
   * False until an organiser picks the format in the configuration. Categories
   * imported from TMS (and created without a format) start unchosen; the draw is
   * refused until a format is saved.
   */
  formatChosen: z.boolean(),
  configuration: tournamentConfigurationSchema,
  configurationLockedSections: z.array(
    z.enum(['groupStage', 'qualification', 'knockout', 'scoring', 'standings', 'draw']),
  ),
});
export type AdminCategoryDetail = z.infer<typeof adminCategoryDetailSchema>;

export const createCategoryRequestSchema = z
  .object({
    name: nonEmptyTextSchema.max(120),
    code: z
      .string()
      .min(1)
      .max(12)
      .regex(/^[A-Z0-9_]+$/, 'Kode kategori hanya boleh huruf besar, angka, atau garis bawah'),
    discipline: disciplineSchema,
    /** Omitted means the organiser picks the format later, in the configuration. */
    format: tournamentFormatSchema.optional(),
    minTeams: positiveIntSchema.min(2).default(2),
    maxTeams: positiveIntSchema.optional(),
    displayOrder: countSchema.optional(),
    /** Omitted means the tournament default configuration is copied. */
    configuration: tournamentConfigurationSchema.optional(),
  })
  .refine((body) => body.maxTeams === undefined || body.maxTeams >= body.minTeams, {
    message: 'Maksimal tim tidak boleh kurang dari minimal tim',
    path: ['maxTeams'],
  });
export type CreateCategoryRequest = z.infer<typeof createCategoryRequestSchema>;

export const updateCategoryRequestSchema = z
  .object({
    name: nonEmptyTextSchema.max(120).optional(),
    minTeams: positiveIntSchema.min(2).optional(),
    maxTeams: positiveIntSchema.nullable().optional(),
    displayOrder: countSchema.optional(),
  })
  .refine((body) => Object.keys(body).length > 0, {
    message: 'Isi minimal satu data',
  });
export type UpdateCategoryRequest = z.infer<typeof updateCategoryRequestSchema>;

/**
 * `POST /admin/categories/:id/validate`
 *
 * `teamCount` may be supplied to preview a configuration before registration closes;
 * omitted, the API uses the confirmed team count.
 */
export const validateCategoryRequestSchema = z.object({
  configuration: tournamentConfigurationSchema.optional(),
  teamCount: countSchema.optional(),
});
export type ValidateCategoryRequest = z.infer<typeof validateCategoryRequestSchema>;

/** `GET /public/categories/:id/champion` */
export const championResultSchema = z.object({
  categoryId: entityIdSchema,
  championTeamId: entityIdSchema,
  runnerUpTeamId: entityIdSchema.nullable(),
  thirdPlaceTeamId: entityIdSchema.nullable(),
});
export type ChampionResult = z.infer<typeof championResultSchema>;
