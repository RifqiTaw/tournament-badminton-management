import type { TournamentFormat } from '../types/enums.js';
import type { RoundScoringOverride, ScoringRules } from './scoring-rules.js';

/**
 * The complete rule set that drives the engine for one category
 * (domain-model.md §3.15, tournament-rules.md §2).
 *
 * This is the entity that makes the system generic. Nothing in the engine reads a
 * rule value from anywhere else.
 */

export const GroupSizePolicy = {
  /** Requires `teamCount === groupCount * teamsPerGroup` exactly. */
  STRICT: 'STRICT',
  /** Distributes as evenly as possible; the first groups absorb the remainder. */
  BALANCED_REMAINDER: 'BALANCED_REMAINDER',
} as const;
export type GroupSizePolicy = (typeof GroupSizePolicy)[keyof typeof GroupSizePolicy];

export const FixtureOrderingMethod = {
  /** Circle method / Berger tables. */
  CIRCLE: 'CIRCLE',
  /** Fixtures supplied by the caller; the engine only validates them. */
  MANUAL: 'MANUAL',
} as const;
export type FixtureOrderingMethod =
  (typeof FixtureOrderingMethod)[keyof typeof FixtureOrderingMethod];

export const DrawMethod = {
  RANDOM_SEEDED: 'RANDOM_SEEDED',
  RANDOM_PURE: 'RANDOM_PURE',
  MANUAL: 'MANUAL',
} as const;
export type DrawMethod = (typeof DrawMethod)[keyof typeof DrawMethod];

export const BracketSizePolicy = {
  NEXT_POWER_OF_TWO: 'NEXT_POWER_OF_TWO',
  /** Requires the qualifier count to already be a power of two. */
  EXACT: 'EXACT',
  /** Reserved extension point; not implemented in V1 (ADR-008). */
  PRELIMINARY_ROUND: 'PRELIMINARY_ROUND',
} as const;
export type BracketSizePolicy = (typeof BracketSizePolicy)[keyof typeof BracketSizePolicy];

export const ByePolicy = {
  TOP_SEEDS: 'TOP_SEEDS',
  RANDOM: 'RANDOM',
  MANUAL: 'MANUAL',
} as const;
export type ByePolicy = (typeof ByePolicy)[keyof typeof ByePolicy];

export const SeedingStrategy = {
  CROSS_GROUP: 'CROSS_GROUP',
  STANDARD_SEEDED: 'STANDARD_SEEDED',
  RANDOM: 'RANDOM',
  MANUAL: 'MANUAL',
} as const;
export type SeedingStrategy = (typeof SeedingStrategy)[keyof typeof SeedingStrategy];

export const UnresolvedTiePolicy = {
  /** Block and wait for an admin decision. The V1 default. */
  MANUAL_DECISION: 'MANUAL_DECISION',
  /** Resolve by recorded seeded lot draw. */
  DRAW_LOT_RECORDED: 'DRAW_LOT_RECORDED',
} as const;
export type UnresolvedTiePolicy =
  (typeof UnresolvedTiePolicy)[keyof typeof UnresolvedTiePolicy];

/** Identifiers of the registered tie breakers (standings-and-tiebreakers.md §4). */
export const TieBreakerId = {
  HEAD_TO_HEAD: 'HEAD_TO_HEAD',
  WINS: 'WINS',
  MATCH_POINTS: 'MATCH_POINTS',
  SET_DIFFERENCE: 'SET_DIFFERENCE',
  SETS_WON: 'SETS_WON',
  SET_RATIO: 'SET_RATIO',
  POINT_DIFFERENCE: 'POINT_DIFFERENCE',
  POINTS_FOR: 'POINTS_FOR',
  POINT_RATIO: 'POINT_RATIO',
  HEAD_TO_HEAD_SET_DIFF: 'HEAD_TO_HEAD_SET_DIFF',
  HEAD_TO_HEAD_POINT_DIFF: 'HEAD_TO_HEAD_POINT_DIFF',
  FEWEST_WALKOVERS_AGAINST: 'FEWEST_WALKOVERS_AGAINST',
  SEED: 'SEED',
  RANDOM_SEEDED: 'RANDOM_SEEDED',
} as const;
export type TieBreakerId = (typeof TieBreakerId)[keyof typeof TieBreakerId];

export interface GroupStageConfiguration {
  readonly enabled: boolean;
  readonly groupCount: number;
  /** Target size. Actual sizes may differ under `BALANCED_REMAINDER`. */
  readonly teamsPerGroup: number;
  /** 1 = single round robin, 2 = double, and so on. */
  readonly matchesPerOpponent: number;
  readonly groupSizePolicy: GroupSizePolicy;
  readonly orderingMethod: FixtureOrderingMethod;
}

export interface QualificationConfiguration {
  /** How many teams advance from each group. */
  readonly topNPerGroup: number;
  /**
   * Whether to top the bracket up with the best teams from the rank immediately
   * below the cut-off. With `topNPerGroup: 2` that rank is third place, which is
   * where the documented name comes from; the mechanism itself is rank-generic.
   */
  readonly includeBestThirds: boolean;
  readonly bestThirdCount: number;
  /** Metrics used to compare teams across groups. `HEAD_TO_HEAD` is never valid here. */
  readonly bestThirdComparison: readonly TieBreakerId[];
  /**
   * Whether to normalise cross-group metrics to per-match averages. Applied
   * automatically when group sizes differ (standings-and-tiebreakers.md §7).
   */
  readonly normaliseAcrossUnequalGroups: boolean;
}

export interface KnockoutConfiguration {
  readonly enabled: boolean;
  readonly bracketSizePolicy: BracketSizePolicy;
  readonly byePolicy: ByePolicy;
  readonly seedingStrategy: SeedingStrategy;
  readonly thirdPlaceMatch: boolean;
  /**
   * Per-round scoring overrides (Phase 12.1). Empty means every knockout round uses
   * the category default `scoring` unchanged — today's behaviour. Lives inside
   * `knockout` deliberately: it is then covered by the same "locked while any stage is
   * active" rule as the rest of the configuration, with no new locking logic needed.
   */
  readonly roundOverrides: readonly RoundScoringOverride[];
}

export interface StandingsRules {
  readonly pointsPerWin: number;
  readonly pointsPerLoss: number;
  /** Ordered and significant: applied strictly left to right. */
  readonly tieBreakers: readonly TieBreakerId[];
  readonly countWalkoverPoints: boolean;
  readonly countRetirementPoints: boolean;
  readonly unresolvedTiePolicy: UnresolvedTiePolicy;
}

export interface DrawConfiguration {
  readonly method: DrawMethod;
  readonly useSeeds: boolean;
  /** How many teams are protected seeds under `RANDOM_SEEDED`. */
  readonly seedCount: number;
  /** Best-effort constraint: never makes a draw unsatisfiable. */
  readonly separateSameClub: boolean;
}

export interface TournamentConfiguration {
  readonly version: number;
  readonly format: TournamentFormat;
  readonly groupStage: GroupStageConfiguration;
  readonly qualification: QualificationConfiguration;
  readonly knockout: KnockoutConfiguration;
  readonly scoring: ScoringRules;
  readonly standings: StandingsRules;
  readonly draw: DrawConfiguration;
}
