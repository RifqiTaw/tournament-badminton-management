import { z } from 'zod';
import { countSchema, positiveIntSchema, reasonSchema } from '../common/primitives.js';
import { tournamentFormatSchema } from '../enums.js';

/**
 * The tournament configuration contract (tournament-rules.md §2).
 *
 * This mirrors the engine's `TournamentConfiguration`. It validates **shape and
 * range** only — whether a configuration is *coherent* for a given team count is a
 * domain question, answered by the engine's `validateAgainstTeamCount`, and is not
 * duplicated here.
 *
 * The one cross-field rule kept at this layer is the walkover/standings contradiction
 * (scoring-rules.md §5.1), because rejecting it needs no tournament state and a
 * client can be told about it immediately.
 */

export const groupSizePolicySchema = z.enum(['STRICT', 'BALANCED_REMAINDER']);
export const fixtureOrderingMethodSchema = z.enum(['CIRCLE', 'MANUAL']);
export const drawMethodSchema = z.enum(['RANDOM_SEEDED', 'RANDOM_PURE', 'MANUAL']);
export const bracketSizePolicySchema = z.enum([
  'NEXT_POWER_OF_TWO',
  'EXACT',
  'PRELIMINARY_ROUND',
]);
export const byePolicySchema = z.enum(['TOP_SEEDS', 'RANDOM', 'MANUAL']);
export const seedingStrategySchema = z.enum([
  'CROSS_GROUP',
  'STANDARD_SEEDED',
  'RANDOM',
  'MANUAL',
]);
export const unresolvedTiePolicySchema = z.enum(['MANUAL_DECISION', 'DRAW_LOT_RECORDED']);
export const walkoverPolicySchema = z.enum([
  'CREDIT_MINIMUM_WIN',
  'CREDIT_FULL_SCORE',
  'NO_CREDIT',
]);
export const retirementPolicySchema = z.enum([
  'KEEP_PLAYED_SETS',
  'AWARD_REMAINING_SETS',
  'TREAT_AS_WALKOVER',
]);

/** The registered tie breakers (standings-and-tiebreakers.md §4). */
export const tieBreakerIdSchema = z.enum([
  'HEAD_TO_HEAD',
  'WINS',
  'MATCH_POINTS',
  'SET_DIFFERENCE',
  'SETS_WON',
  'SET_RATIO',
  'POINT_DIFFERENCE',
  'POINTS_FOR',
  'POINT_RATIO',
  'HEAD_TO_HEAD_SET_DIFF',
  'HEAD_TO_HEAD_POINT_DIFF',
  'FEWEST_WALKOVERS_AGAINST',
  'SEED',
  'RANDOM_SEEDED',
]);
export type TieBreakerId = z.infer<typeof tieBreakerIdSchema>;

/** The rules that decide a single set. */
export const setRulesSchema = z.object({
  pointsToWin: positiveIntSchema,
  winBy: positiveIntSchema,
  maxPoints: z.number().int().min(1).nullable(),
});

export const scoringRulesSchema = setRulesSchema
  .extend({
    bestOf: positiveIntSchema.refine((value) => value % 2 === 1, {
      message: 'Jumlah gim (best of) di bagian Penilaian harus ganjil: 1, 3, atau 5',
    }),
    decidingSetRules: setRulesSchema.nullable(),
    walkoverPolicy: walkoverPolicySchema,
    retirementPolicy: retirementPolicySchema,
  })
  .refine(
    (rules) => rules.maxPoints === null || rules.maxPoints >= rules.pointsToWin,
    { message: 'Poin maksimal tidak boleh kurang dari poin untuk menang', path: ['maxPoints'] },
  )
  .refine(
    (rules) =>
      rules.decidingSetRules === null ||
      rules.decidingSetRules.maxPoints === null ||
      rules.decidingSetRules.maxPoints >= rules.decidingSetRules.pointsToWin,
    {
      message: 'Poin maksimal gim penentuan tidak boleh kurang dari poin untuk menangnya',
      path: ['decidingSetRules', 'maxPoints'],
    },
  );
export type ScoringRules = z.infer<typeof scoringRulesSchema>;

export const groupStageConfigurationSchema = z.object({
  enabled: z.boolean(),
  groupCount: positiveIntSchema,
  teamsPerGroup: z.number().int().min(2),
  matchesPerOpponent: positiveIntSchema,
  groupSizePolicy: groupSizePolicySchema,
  orderingMethod: fixtureOrderingMethodSchema,
});

export const qualificationConfigurationSchema = z
  .object({
    topNPerGroup: positiveIntSchema,
    includeBestThirds: z.boolean(),
    bestThirdCount: countSchema,
    bestThirdComparison: z
      .array(tieBreakerIdSchema)
      .refine((ids) => !ids.includes('HEAD_TO_HEAD'), {
        message: 'Pertemuan langsung tidak bisa dipakai untuk membandingkan tim antar grup',
      }),
    normaliseAcrossUnequalGroups: z.boolean(),
  })
  .refine(
    (config) => (config.includeBestThirds ? config.bestThirdCount >= 1 : config.bestThirdCount === 0),
    {
      message:
        'Jumlah peringkat ketiga terbaik minimal 1 jika opsi itu aktif, dan 0 jika tidak aktif',
      path: ['bestThirdCount'],
    },
  );

/**
 * A knockout round's scoring override (Phase 12.1). Keyed by `roundNumber` — the
 * structural ordinal a bracket round already carries — never by a display label such
 * as "Semifinal". Only the four tunable set properties are overridable per round;
 * `decidingSetRules`, `walkoverPolicy` and `retirementPolicy` always come from the
 * category default `scoring` and cannot vary by round.
 *
 * Only shape is checked here (contracts validate shape and range, not coherence —
 * see the file header). Whether an override's *effective*, resolved rules are
 * internally coherent (e.g. a cap below an overridden target) needs the category
 * default to resolve against, so that check lives in the engine's `validateStructure`.
 */
export const roundScoringOverrideSchema = z.object({
  roundNumber: positiveIntSchema,
  bestOf: positiveIntSchema
    .refine((value) => value % 2 === 1, { message: 'Best of di "Aturan skor per babak" harus ganjil: 1, 3, atau 5' })
    .optional(),
  pointsToWin: positiveIntSchema.optional(),
  winBy: positiveIntSchema.optional(),
  maxPoints: z.number().int().min(1).nullable().optional(),
});
export type RoundScoringOverride = z.infer<typeof roundScoringOverrideSchema>;

export const knockoutConfigurationSchema = z.object({
  enabled: z.boolean(),
  bracketSizePolicy: bracketSizePolicySchema,
  byePolicy: byePolicySchema,
  seedingStrategy: seedingStrategySchema,
  thirdPlaceMatch: z.boolean(),
  /** Empty means every knockout round uses the category default `scoring` — today's behaviour. */
  roundOverrides: z
    .array(roundScoringOverrideSchema)
    .default([])
    .refine(
      (entries) => new Set(entries.map((entry) => entry.roundNumber)).size === entries.length,
      { message: 'Satu babak hanya boleh punya satu aturan skor' },
    ),
});

export const standingsRulesSchema = z.object({
  pointsPerWin: z.number().int(),
  pointsPerLoss: z.number().int(),
  tieBreakers: z
    .array(tieBreakerIdSchema)
    .min(1, 'Pilih minimal satu penentu peringkat')
    .refine((ids) => new Set(ids).size === ids.length, {
      message: 'Penentu peringkat tidak boleh dobel',
    }),
  countWalkoverPoints: z.boolean(),
  countRetirementPoints: z.boolean(),
  unresolvedTiePolicy: unresolvedTiePolicySchema,
});

export const drawConfigurationSchema = z.object({
  method: drawMethodSchema,
  useSeeds: z.boolean(),
  seedCount: countSchema,
  separateSameClub: z.boolean(),
});

export const tournamentConfigurationSchema = z
  .object({
    version: positiveIntSchema,
    format: tournamentFormatSchema,
    groupStage: groupStageConfigurationSchema,
    qualification: qualificationConfigurationSchema,
    knockout: knockoutConfigurationSchema,
    scoring: scoringRulesSchema,
    standings: standingsRulesSchema,
    draw: drawConfigurationSchema,
  })
  .refine(
    (config) =>
      !(
        config.scoring.walkoverPolicy === 'CREDIT_FULL_SCORE' &&
        !config.standings.countWalkoverPoints
      ),
    {
      message:
        'Aturan walkover "menang skor penuh" memberi poin buatan, jadi "Hitung poin walkover" harus aktif',
      path: ['standings', 'countWalkoverPoints'],
    },
  )
  .refine(
    (config) => config.format !== 'SINGLE_ELIMINATION' || !config.groupStage.enabled,
    {
      message: 'Format sistem gugur saja tidak memakai fase grup',
      path: ['groupStage', 'enabled'],
    },
  )
  .refine(
    (config) => config.format !== 'GROUP_KNOCKOUT' || config.groupStage.enabled,
    {
      message: 'Format dengan fase grup wajib memakai fase grup',
      path: ['groupStage', 'enabled'],
    },
  );
export type TournamentConfiguration = z.infer<typeof tournamentConfigurationSchema>;

/** `PUT /admin/categories/:id/configuration` */
export const replaceConfigurationRequestSchema = z.object({
  configuration: tournamentConfigurationSchema,
});
export type ReplaceConfigurationRequest = z.infer<typeof replaceConfigurationRequestSchema>;

/**
 * `POST /admin/categories/:id/configuration/apply-scoring` — copies this category's saved
 * main scoring rules to every other category of the tournament. Rules per round are not
 * copied: round numbers differ between categories.
 */
export const applyScoringResultSchema = z.object({
  updated: z.array(z.string()),
  /** Categories that already had exactly these rules. */
  unchanged: z.array(z.string()),
  skipped: z.array(z.object({ name: z.string(), reason: z.string() })),
});
export type ApplyScoringResult = z.infer<typeof applyScoringResultSchema>;

/** `POST /admin/categories/:id/configuration/override` — forces a locked change. */
export const overrideConfigurationRequestSchema = z.object({
  configuration: tournamentConfigurationSchema,
  reason: reasonSchema,
});
export type OverrideConfigurationRequest = z.infer<typeof overrideConfigurationRequestSchema>;

/**
 * The concrete plan a configuration produces for a team count.
 *
 * Returned by `POST /admin/categories/:id/validate`, and what the admin UI shows as a
 * preview before anything is committed.
 */
export const configurationPlanSchema = z.object({
  groupSizes: z.array(countSchema),
  totalQualifiers: countSchema,
  bracketSize: countSchema,
  byeCount: countSchema,
  matchesPerGroup: z.array(countSchema),
  totalGroupMatches: countSchema,
  totalKnockoutMatches: countSchema,
});
export type ConfigurationPlan = z.infer<typeof configurationPlanSchema>;

export const validationIssueSchema = z.object({
  field: z.string(),
  message: z.string(),
});

/** `POST /admin/categories/:id/validate` response. */
export const configurationValidationResultSchema = z.object({
  valid: z.boolean(),
  plan: configurationPlanSchema.nullable(),
  errors: z.array(validationIssueSchema),
  warnings: z.array(validationIssueSchema),
});
export type ConfigurationValidationResult = z.infer<
  typeof configurationValidationResultSchema
>;
