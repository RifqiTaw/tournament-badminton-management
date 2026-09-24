import { setsToWin } from '../config/scoring-rules.js';
import type { ScoringRules } from '../config/scoring-rules.js';
import { Side } from '../types/enums.js';
import type { MatchSet } from '../types/entities.js';

/**
 * Match win condition (scoring-rules.md §3).
 *
 * The winner is whichever side first reaches `setsToWin` completed, won sets. The
 * engine always computes this; it never trusts a submitted winner.
 */

export interface SetTally {
  readonly home: number;
  readonly away: number;
}

/**
 * Counts won sets. A set completed without a winner — the interrupted set of a
 * retirement — contributes to neither side, which is what makes a `1-1 RET`
 * scoreline come out correct.
 */
export function countWonSets(sets: readonly MatchSet[]): SetTally {
  let home = 0;
  let away = 0;
  for (const set of sets) {
    if (set.winner === Side.HOME) home += 1;
    else if (set.winner === Side.AWAY) away += 1;
  }
  return { home, away };
}

/** True when a side has reached `setsToWin`. */
export function isMatchDecided(sets: readonly MatchSet[], rules: ScoringRules): boolean {
  const target = setsToWin(rules);
  const tally = countWonSets(sets);
  return tally.home >= target || tally.away >= target;
}

/** The winning side, or `null` when the match is not yet decided on sets alone. */
export function getMatchWinner(
  sets: readonly MatchSet[],
  rules: ScoringRules,
): Side | null {
  const target = setsToWin(rules);
  const tally = countWonSets(sets);
  if (tally.home >= target) return Side.HOME;
  if (tally.away >= target) return Side.AWAY;
  return null;
}

/**
 * Whether another set may be started.
 *
 * A match ends the instant `setsToWin` is reached, so a best-of-3 won 2-0 has two
 * sets, not three. Starting a third is rejected rather than silently allowed.
 */
export function canStartAnotherSet(
  sets: readonly MatchSet[],
  rules: ScoringRules,
): boolean {
  if (sets.length >= rules.bestOf) return false;
  return !isMatchDecided(sets, rules);
}

/** The number of the next set to be played, 1-based. */
export function nextSetNumber(sets: readonly MatchSet[]): number {
  return sets.length + 1;
}
