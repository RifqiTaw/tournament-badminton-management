/**
 * Scoring configuration (scoring-rules.md §1).
 *
 * Every value here is data. There is no literal 21, 2 or 30 anywhere in the scoring
 * engine — those live only in configuration payloads and test fixtures.
 */

export const WalkoverPolicy = {
  /** Credit the win and the set tally, but no rally points. The V1 default. */
  CREDIT_MINIMUM_WIN: 'CREDIT_MINIMUM_WIN',
  /** Credit a synthetic maximum scoreline (`pointsToWin` - 0 for each set). */
  CREDIT_FULL_SCORE: 'CREDIT_FULL_SCORE',
  /** Credit the win only: no sets, no points. */
  NO_CREDIT: 'NO_CREDIT',
} as const;
export type WalkoverPolicy = (typeof WalkoverPolicy)[keyof typeof WalkoverPolicy];

export const RetirementPolicy = {
  /** Played sets stand exactly as played. The V1 default. */
  KEEP_PLAYED_SETS: 'KEEP_PLAYED_SETS',
  /** Played sets stand; the winner is topped up to `setsToWin`. */
  AWARD_REMAINING_SETS: 'AWARD_REMAINING_SETS',
  /** Discard the scores and treat the match as a walkover. */
  TREAT_AS_WALKOVER: 'TREAT_AS_WALKOVER',
} as const;
export type RetirementPolicy = (typeof RetirementPolicy)[keyof typeof RetirementPolicy];

/** The rules that decide a single set. */
export interface SetRules {
  readonly pointsToWin: number;
  readonly winBy: number;
  /** Hard cap; `null` means unlimited deuce. */
  readonly maxPoints: number | null;
}

export interface ScoringRules extends SetRules {
  /** Odd: 1, 3, 5. `setsToWin` is always derived as `ceil(bestOf / 2)`. */
  readonly bestOf: number;
  /** Optional override applied only to set number `bestOf`. */
  readonly decidingSetRules: SetRules | null;
  readonly walkoverPolicy: WalkoverPolicy;
  readonly retirementPolicy: RetirementPolicy;
}

/** Sets needed to win a match. Always derived, never stored independently. */
export function setsToWin(rules: Pick<ScoringRules, 'bestOf'>): number {
  return Math.ceil(rules.bestOf / 2);
}

/** The rules in force for a given set number, applying `decidingSetRules` if present. */
export function resolveSetRules(setNumber: number, rules: ScoringRules): SetRules {
  if (rules.decidingSetRules !== null && setNumber === rules.bestOf) {
    return rules.decidingSetRules;
  }
  return {
    pointsToWin: rules.pointsToWin,
    winBy: rules.winBy,
    maxPoints: rules.maxPoints,
  };
}

/**
 * A knockout round's scoring override (Phase 12.1, tournament-rules.md §2).
 *
 * Keyed by `roundNumber` — the structural, config-independent ordinal a bracket round
 * already carries (`knockout/bracket-structure.ts`) — never by a display label such as
 * "Semifinal", which is derived and not a stable identifier. Only the four tunable set
 * properties are overridable per round; `decidingSetRules`, `walkoverPolicy` and
 * `retirementPolicy` always come from the category default.
 */
export interface RoundScoringOverride {
  readonly roundNumber: number;
  readonly bestOf?: number | undefined;
  readonly pointsToWin?: number | undefined;
  readonly winBy?: number | undefined;
  readonly maxPoints?: number | null | undefined;
}

/**
 * The effective `ScoringRules` for one knockout round: the category default with the
 * matching override's fields (if any) applied on top. No matching override means the
 * category default, unchanged — this is what makes "no override" behave exactly like
 * today (ADR-004: still frozen once onto the match at creation, never re-read later).
 */
export function resolveRoundScoring(
  rules: ScoringRules,
  overrides: readonly RoundScoringOverride[],
  roundNumber: number,
): ScoringRules {
  const override = overrides.find((entry) => entry.roundNumber === roundNumber);
  if (override === undefined) return rules;
  return {
    ...rules,
    ...(override.bestOf === undefined ? {} : { bestOf: override.bestOf }),
    ...(override.pointsToWin === undefined ? {} : { pointsToWin: override.pointsToWin }),
    ...(override.winBy === undefined ? {} : { winBy: override.winBy }),
    ...(override.maxPoints === undefined ? {} : { maxPoints: override.maxPoints }),
  };
}
