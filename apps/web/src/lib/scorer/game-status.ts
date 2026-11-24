import type { ScorerMatch } from '@tournament/contracts';

import { setRulesFor, setsToWin, setsWon, setWinner, type Side } from './local-rules';

type Rules = ScorerMatch['scoringRules'];

/** What the score of a game means right now, so the referee sees it without reading numbers. */
export interface GameStatus {
  /** GP: the next point wins the game. MP: it also wins the match. */
  readonly home: 'GP' | 'MP' | null;
  readonly away: 'GP' | 'MP' | null;
  /** Tied at (or past) the target with a lead still needed. */
  readonly deuce: boolean;
  /** The side that has won this game, once the score says so. */
  readonly won: Side | null;
}

export function gameStatus(match: ScorerMatch, setNumber: number, home: number, away: number): GameStatus {
  const rules: Rules = match.scoringRules;
  const won = setWinner(setNumber, home, away, rules);
  if (won !== null) return { home: null, away: null, deuce: false, won };
  const tally = setsWon(match.sets);
  const needed = setsToWin(rules);
  const label = (side: Side): 'GP' | 'MP' | null => {
    const next = setWinner(setNumber, home + (side === 'HOME' ? 1 : 0), away + (side === 'AWAY' ? 1 : 0), rules);
    if (next !== side) return null;
    return (side === 'HOME' ? tally.home : tally.away) + 1 >= needed ? 'MP' : 'GP';
  };
  const gameHome = label('HOME');
  const gameAway = label('AWAY');
  const setRules = setRulesFor(setNumber, rules);
  const deuce = gameHome === null && gameAway === null && setRules.winBy >= 2 && home === away && home >= setRules.pointsToWin - 1;
  return { home: gameHome, away: gameAway, deuce, won: null };
}

/**
 * Which service box the server serves from: the right one while the serving side's own
 * score is even, the left one while it is odd (rally-point scoring, singles and doubles).
 */
export const serveFromRight = (servingScore: number): boolean => servingScore % 2 === 0;
