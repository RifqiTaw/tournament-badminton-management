import type { ScorerMatch } from '@tournament/contracts';

/**
 * Badminton set and match rules, evaluated on the court phone so a point shows the
 * instant it is tapped. They mirror the engine's (`packages/domain/src/scoring`); the
 * server still validates everything it receives, so a disagreement can only make the
 * phone defer to the server, never record something the server would refuse.
 */

type Rules = ScorerMatch['scoringRules'];
type SetRules = { pointsToWin: number; winBy: number; maxPoints: number | null };
export type Side = 'HOME' | 'AWAY';

export function setRulesFor(setNumber: number, rules: Rules): SetRules {
  if (rules.decidingSetRules !== null && setNumber === rules.bestOf) return rules.decidingSetRules;
  return { pointsToWin: rules.pointsToWin, winBy: rules.winBy, maxPoints: rules.maxPoints };
}

function hasSideWon(side: number, opponent: number, rules: SetRules): boolean {
  if (side >= rules.pointsToWin && side - opponent >= rules.winBy) return true;
  return rules.maxPoints !== null && side === rules.maxPoints && side > opponent;
}

/** The side that has won a set at this score, or null while it is still open. */
export function setWinner(setNumber: number, home: number, away: number, rules: Rules): Side | null {
  const setRules = setRulesFor(setNumber, rules);
  if (hasSideWon(home, away, setRules)) return 'HOME';
  if (hasSideWon(away, home, setRules)) return 'AWAY';
  return null;
}

export const setsToWin = (rules: Rules) => Math.floor(rules.bestOf / 2) + 1;

export function setsWon(sets: ScorerMatch['sets']): { home: number; away: number } {
  return {
    home: sets.filter((set) => set.status === 'COMPLETED' && set.winner === 'HOME').length,
    away: sets.filter((set) => set.status === 'COMPLETED' && set.winner === 'AWAY').length,
  };
}

export function matchWinner(sets: ScorerMatch['sets'], rules: Rules): Side | null {
  const won = setsWon(sets);
  if (won.home >= setsToWin(rules)) return 'HOME';
  if (won.away >= setsToWin(rules)) return 'AWAY';
  return null;
}

/** The highest score a set may show; points beyond it are refused. */
export function scoreCap(setNumber: number, rules: Rules): number | null {
  return setRulesFor(setNumber, rules).maxPoints;
}
