import { z } from 'zod';

import { countSchema, entityIdSchema } from '../common/primitives.js';
import { categoryDisciplineSchema, competitionModeSchema } from '../enums.js';

/**
 * Importing the participants of a draw (an Excel file with one sheet per event, as PBSI
 * draws are kept): `POST /admin/tournaments/:id/participant-import/preview` reports what
 * the file would do, and `.../participant-import` does it. Both take the same body.
 */
export const participantImportRequestSchema = z.object({
  fileName: z.string().min(1).max(200),
  /** The .xlsx file, base64-encoded. */
  fileBase64: z.string().min(1).max(1_000_000, 'File terlalu besar (maksimal sekitar 700 KB)'),
});
export type ParticipantImportRequest = z.infer<typeof participantImportRequestSchema>;

/**
 * One event of the file (its sheets share the code before " - ": "TPA - Main Draw") and
 * the category it goes into. CREATE: the category is made; UPDATE: an existing one gains
 * the missing teams; LOCKED: its draw is done, so nothing is added; BLOCKED: singles vs
 * doubles disagree, the tournament no longer takes new categories, or the sheet lists
 * squads without a team category (beregu) to put them in: that one is made by hand
 * first, since a file does not say how a tie is played.
 */
export const participantImportCategoryPlanSchema = z.object({
  code: z.string(),
  sheets: z.array(z.string()),
  /** Meaningless when competitionMode is TEAM. */
  discipline: categoryDisciplineSchema,
  /** TEAM: each entry is a squad of the team category (beregu). */
  competitionMode: competitionModeSchema,
  /** BLOCKED because the sheet lists squads and there is no team category for them yet; notes say what to do. */
  needsTeamCategory: z.boolean(),
  categoryId: entityIdSchema.nullable(),
  categoryName: z.string(),
  action: z.enum(['CREATE', 'UPDATE', 'LOCKED', 'BLOCKED']),
  /** Entries (players, pairs or squads) the file lists for it. */
  entries: countSchema,
  teamsToCreate: countSchema,
  unchanged: countSchema,
  seeded: countSchema,
  notes: z.array(z.string()),
});
export type ParticipantImportCategoryPlan = z.infer<typeof participantImportCategoryPlanSchema>;

export const participantImportSkippedSchema = z.object({
  sheet: z.string(),
  /** The spreadsheet row number. */
  row: z.number().int(),
  reason: z.string(),
});

export const participantImportPlanSchema = z.object({
  categories: z.array(participantImportCategoryPlanSchema),
  playersToCreate: countSchema,
  playersMatched: countSchema,
  skipped: z.array(participantImportSkippedSchema),
  warnings: z.array(z.string()),
  saved: z.boolean(),
});
export type ParticipantImportPlan = z.infer<typeof participantImportPlanSchema>;
