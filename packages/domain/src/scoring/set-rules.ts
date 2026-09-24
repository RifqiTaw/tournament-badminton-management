import { resolveSetRules } from '../config/scoring-rules.js';
import type { ScoringRules, SetRules } from '../config/scoring-rules.js';
import { invalidScore, scoreExceedsCap, setNotWon } from '../errors/constructors.js';
import type { DomainError } from '../errors/domain-error.js';
import { err, ok } from '../support/result.js';
import type { Result } from '../support/result.js';
import { Side } from '../types/enums.js';
import type { MatchSet } from '../types/entities.js';

export { resolveSetRules };

/**
 * Set win condition (scoring-rules.md §2):
 *
 *   WON(a, b) = (a >= pointsToWin AND a - b >= winBy)
 *            OR (maxPoints != null AND a = maxPoints AND a > b)
 *
 * The cap clause is what makes a golden point at `maxPoints - 1` all work without
 * any special case: reaching the cap overrides the `winBy` requirement.
 */
export function hasSideWon(sideScore: number, opponentScore: number, rules: SetRules): boolean {
  if (sideScore >= rules.pointsToWin && sideScore - opponentScore >= rules.winBy) {
    return true;
  }
  return rules.maxPoints !== null && sideScore === rules.maxPoints && sideScore > opponentScore;
}

/** True when either side satisfies the win condition. */
export function isSetWon(homeScore: number, awayScore: number, rules: SetRules): boolean {
  return (
    hasSideWon(homeScore, awayScore, rules) || hasSideWon(awayScore, homeScore, rules)
  );
}

/** The winning side of a score, or `null` when nobody has won yet. */
export function getSetWinnerFromScore(
  homeScore: number,
  awayScore: number,
  rules: SetRules,
): Side | null {
  if (hasSideWon(homeScore, awayScore, rules)) return Side.HOME;
  if (hasSideWon(awayScore, homeScore, rules)) return Side.AWAY;
  return null;
}

/** The winning side of a stored set, computed from its score. */
export function getSetWinner(set: MatchSet, rules: ScoringRules): Side | null {
  return getSetWinnerFromScore(
    set.homeScore,
    set.awayScore,
    resolveSetRules(set.setNumber, rules),
  );
}

/**
 * Permissive validation for a set that is still being played (scoring-rules.md §4.1).
 *
 * Deliberately lenient: scorers fix typos mid-rally and the system should not fight
 * them. Only genuinely impossible values are rejected.
 */
export function validateLiveSetScore(
  homeScore: number,
  awayScore: number,
  rules: SetRules,
): Result<void, DomainError> {
  if (!Number.isInteger(homeScore) || !Number.isInteger(awayScore)) {
    return err(
      invalidScore('Scores must be integers', { homeScore, awayScore }),
    );
  }
  if (homeScore < 0 || awayScore < 0) {
    return err(
      invalidScore('Scores must not be negative', { homeScore, awayScore }),
    );
  }
  if (rules.maxPoints !== null && (homeScore > rules.maxPoints || awayScore > rules.maxPoints)) {
    return err(scoreExceedsCap(homeScore, awayScore, rules.maxPoints));
  }
  return ok(undefined);
}

/**
 * Strict validation for completing a set (scoring-rules.md §4.2).
 *
 * The win condition must hold exactly. A score that is merely plausible is rejected.
 */
export function validateCompletedSetScore(
  homeScore: number,
  awayScore: number,
  rules: SetRules,
): Result<Side, DomainError> {
  const live = validateLiveSetScore(homeScore, awayScore, rules);
  if (!live.ok) return live;

  if (homeScore === awayScore) {
    return err(
      invalidScore(`A completed set cannot be tied at ${homeScore}-${awayScore}`, {
        homeScore,
        awayScore,
      }),
    );
  }

  const winner = getSetWinnerFromScore(homeScore, awayScore, rules);
  if (winner === null) {
    return err(
      setNotWon(homeScore, awayScore, {
        pointsToWin: rules.pointsToWin,
        winBy: rules.winBy,
        maxPoints: rules.maxPoints,
      }),
    );
  }

  return ok(winner);
}
