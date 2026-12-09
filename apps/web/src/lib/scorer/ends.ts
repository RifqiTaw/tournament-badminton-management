import type { ScorerMatch } from '@tournament/contracts';

import { setRulesFor, type Side } from './local-rules';

type Rules = ScorerMatch['scoringRules'];

/** Seconds of rest at the interval within a game, and between two games (BWF Law 16.2). */
export const INTERVAL_SECONDS = 60;
export const BETWEEN_GAMES_SECONDS = 120;

/**
 * The score at which a game breaks for its interval: when the leading side first reaches
 * half the game, rounded up — 11 in a game to 21, 8 in a game to 15. Null for a game too
 * short to have one.
 */
export function intervalPoint(setNumber: number, rules: Rules): number | null {
  const { pointsToWin } = setRulesFor(setNumber, rules);
  const point = Math.ceil(pointsToWin / 2);
  return point >= 2 && point < pointsToWin ? point : null;
}

/** The game that settles the match if it gets that far (the third of three; a one-game match). */
export const isDecidingGame = (setNumber: number, rules: Rules): boolean => setNumber === rules.bestOf;

/**
 * Whether this score is the interval: the side that just scored has reached the interval
 * point first. Over as soon as the next rally is played.
 */
export function atInterval(setNumber: number, home: number, away: number, lastWinner: Side | null, rules: Rules): boolean {
  const point = intervalPoint(setNumber, rules);
  if (point === null || lastWinner === null) return false;
  const [scorer, other] = lastWinner === 'HOME' ? [home, away] : [away, home];
  return scorer === point && other < point;
}

/**
 * How many times the players have changed ends before this moment of the match: after
 * every game, and once more in the deciding game when the leader reaches the interval
 * (BWF Law 8). An odd count means the sides are the other way round from game 1.
 */
export function endChanges(setNumber: number, home: number, away: number, rules: Rules): number {
  const point = intervalPoint(setNumber, rules);
  const midGame = isDecidingGame(setNumber, rules) && point !== null && Math.max(home, away) >= point ? 1 : 0;
  return Math.max(0, setNumber - 1) + midGame;
}
