import type { Match } from '../types/entities.js';
import { EMPTY_CONTRIBUTION, type MatchContribution, type TeamContribution } from '../scoring/contribution.js';

/** Actual cumulative points count once, including retirement; no invented sets or WO points. */
export function relayContribution(match: Match): MatchContribution {
  if (match.status !== 'COMPLETED' || !match.winnerTeamId || !match.homeTeamId || !match.awayTeamId || !match.relayScore || match.resultType === 'NO_RESULT') return EMPTY_CONTRIBUTION;
  const home = match.resultType === 'WALKOVER' ? 0 : match.relayScore.homeScore;
  const away = match.resultType === 'WALKOVER' ? 0 : match.relayScore.awayScore;
  const side = (teamId: string, pointsFor: number, pointsAgainst: number): TeamContribution => ({
    played: 1, wins: match.winnerTeamId === teamId ? 1 : 0, losses: match.winnerTeamId === teamId ? 0 : 1,
    setsWon: 0, setsLost: 0, pointsFor, pointsAgainst,
    walkoversAgainst: match.resultType === 'WALKOVER' && match.walkoverAgainstTeamId === teamId ? 1 : 0,
  });
  return { home: side(match.homeTeamId, home, away), away: side(match.awayTeamId, away, home) };
}
