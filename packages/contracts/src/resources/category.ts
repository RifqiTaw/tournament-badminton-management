import { relayConfigurationSchema } from './relay.js';
import { z } from 'zod';
import {
  countSchema,
  entityIdSchema,
  nonEmptyTextSchema,
  positiveIntSchema,
} from '../common/primitives.js';
import {
  categoryStatusSchema,
  competitionModeSchema,
  categoryDisciplineSchema,
  teamMatchFormatSchema,
  tournamentFormatSchema,
} from '../enums.js';
import { tournamentConfigurationSchema } from './configuration.js';
import { relaySegmentKindSchema, tieRubberDefinitionSchema } from './rubber.js';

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
  discipline: categoryDisciplineSchema,
  competitionMode: competitionModeSchema,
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

/** One rubber of a TEAM NORMAL tie; its position in the list is its order of play. */
/** Odd so the winning squad always holds an outright majority (Phase 12.5). */
export const tieRubbersSchema = z
  .array(tieRubberDefinitionSchema)
  .min(1)
  .max(9)
  .refine((rubbers) => rubbers.length % 2 === 1, { message: 'Jumlah partai harus ganjil' });

export const categoryDetailSchema = categorySummarySchema.extend({
  minTeams: positiveIntSchema,
  maxTeams: positiveIntSchema.nullable(),
  confirmedTeams: countSchema,
  formatSummary: formatSummarySchema,
  /** Fewest players in a squad of a TEAM category (Phase 12.3); always null for INDIVIDUAL. */
  rosterSize: positiveIntSchema.nullable(),
  /** Most players in a squad; null means no limit. */
  rosterMaxSize: positiveIntSchema.nullable().optional(),
  /** How TEAM squads meet; always null for INDIVIDUAL. */
  teamMatchFormat: teamMatchFormatSchema.nullable(),
  /** The rubbers of every NORMAL tie, in order of play; null until configured. */
  tieRubbers: z.array(tieRubberDefinitionSchema).nullable(),
  relayCheckpoints: relayConfigurationSchema.shape.checkpoints.nullable().optional(),
  /** Who plays each relay segment, one per checkpoint; null means every segment is open doubles. */
  relaySegments: z.array(relaySegmentKindSchema).nullable().optional(),
  /**
   * APP: this app draws and lays out the matches. IMPORT: they come from an imported
   * order of play (Tournament Planner, the PBSI system), whose draw stays the source.
   */
  scheduleSource: z.enum(['APP', 'IMPORT']).optional(),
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
    discipline: categoryDisciplineSchema,
    /** Omitted means INDIVIDUAL. TEAM registers squads (Phase 12.3) and plays NORMAL ties (Phase 12.5); RELAY is not operational yet. */
    competitionMode: competitionModeSchema.default('INDIVIDUAL'),
    /** Required for TEAM (the fewest players a squad may have); must be omitted otherwise. */
    rosterSize: positiveIntSchema.optional(),
    /** TEAM only; omitted means no upper limit. */
    rosterMaxSize: positiveIntSchema.optional(),
    /** TEAM only; omitted means NORMAL. */
    teamMatchFormat: teamMatchFormatSchema.optional(),
    /** NORMAL only; may also be set later, before the draw. */
    tieRubbers: tieRubbersSchema.optional(),
    relayCheckpoints: relayConfigurationSchema.shape.checkpoints.optional(),
    /** RELAY only, one per checkpoint; omitted means every segment is open doubles. */
    relaySegments: z.array(relaySegmentKindSchema).optional(),
    /** Omitted means the organiser picks the format later, in the configuration. */
    format: tournamentFormatSchema.optional(),
    minTeams: positiveIntSchema.min(2).default(2),
    maxTeams: positiveIntSchema.optional(),
    displayOrder: countSchema.optional(),
    /** Omitted means the tournament default configuration is copied. */
    configuration: tournamentConfigurationSchema.optional(),
  })
  .refine((body) => body.relayCheckpoints === undefined || (body.competitionMode === 'TEAM' && body.teamMatchFormat === 'RELAY'), { message: 'Checkpoint hanya untuk estafet', path: ['relayCheckpoints'] })
  .refine((body) => body.relaySegments === undefined || (body.teamMatchFormat === 'RELAY' && body.relaySegments.length === body.relayCheckpoints?.length), { message: 'Jumlah segmen estafet harus sama dengan jumlah checkpoint', path: ['relaySegments'] })
  .refine((body) => body.teamMatchFormat !== 'RELAY' || (body.rosterSize !== undefined && body.rosterSize >= 2), { message: 'Estafet membutuhkan minimal dua pemain per skuad', path: ['rosterSize'] })
  .refine((body) => !body.relaySegments?.some((segment) => segment.discipline === 'TRIPLES') || (body.rosterSize !== undefined && body.rosterSize >= 3), { message: 'Segmen tiga lawan tiga membutuhkan minimal tiga pemain per skuad', path: ['rosterSize'] })
  .refine((body) => body.maxTeams === undefined || body.maxTeams >= body.minTeams, {
    message: 'Maksimal tim tidak boleh kurang dari minimal tim',
    path: ['maxTeams'],
  })
  .refine((body) => body.competitionMode !== 'TEAM' || body.rosterSize !== undefined, {
    message: 'Kategori beregu harus menentukan ukuran skuad',
    path: ['rosterSize'],
  })
  .refine((body) => body.competitionMode === 'TEAM' || body.rosterSize === undefined, {
    message: 'Ukuran skuad hanya untuk kategori beregu',
    path: ['rosterSize'],
  })
  .refine((body) => body.rosterMaxSize === undefined || (body.competitionMode === 'TEAM' && body.rosterSize !== undefined && body.rosterMaxSize >= body.rosterSize), {
    message: 'Maksimal pemain per tim tidak boleh kurang dari minimalnya, dan hanya untuk kategori beregu',
    path: ['rosterMaxSize'],
  })
  .refine((body) => body.competitionMode === 'TEAM' || body.teamMatchFormat === undefined, {
    message: 'Format pertandingan beregu hanya untuk kategori beregu',
    path: ['teamMatchFormat'],
  })
  .refine(
    (body) => body.tieRubbers === undefined || (body.competitionMode === 'TEAM' && (body.teamMatchFormat ?? 'NORMAL') === 'NORMAL'),
    { message: 'Susunan partai hanya untuk kategori beregu format normal', path: ['tieRubbers'] },
  );
export type CreateCategoryRequest = z.infer<typeof createCategoryRequestSchema>;

export const updateCategoryRequestSchema = z
  .object({
    name: nonEmptyTextSchema.max(120).optional(),
    minTeams: positiveIntSchema.min(2).optional(),
    maxTeams: positiveIntSchema.nullable().optional(),
    displayOrder: countSchema.optional(),
    /** TEAM only, and only before the draw; registered squads must still fit. */
    rosterSize: positiveIntSchema.optional(),
    rosterMaxSize: positiveIntSchema.nullable().optional(),
    /** Only on a TEAM NORMAL category, and only before the draw. */
    tieRubbers: tieRubbersSchema.optional(),
    relayCheckpoints: relayConfigurationSchema.shape.checkpoints.optional(),
    /** RELAY only; null returns every segment to open doubles. */
    relaySegments: z.array(relaySegmentKindSchema).nullable().optional(),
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
