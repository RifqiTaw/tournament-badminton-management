import type { MatchSummary, ServiceState } from '@tournament/contracts';

import { isTie, scoreOf, showsScore } from './team-tie';

export interface LiveScoreFields {
  status: MatchSummary['status'];
  /** "2–1", or "2–1 partai" for a tie; null while there is nothing to show. */
  score: string | null;
  /** Points per game; empty for walkovers, ties and relays. */
  sets: { home: number; away: number; live: boolean }[];
  serviceState: ServiceState | null;
  winner: 'home' | 'away' | null;
  /** Ids of the players in the relay segment being played; empty otherwise. */
  onCourt: string[];
  /** The relay player serving now, by id. */
  servingId: string | null;
  /** When the score last changed on the server. */
  updatedAt: string | null;
  /** The match clock: when the match started, and when it finished. */
  startedAt: string | null;
  completedAt: string | null;
}

/**
 * The player serving in a relay, by id: its card lists squads, not a line-up, so an index
 * would not do.
 */
export function relayServer(match: MatchSummary): string | null {
  if (match.status !== 'IN_PROGRESS' || !match.relay?.canScore) return null;
  const segment = match.relay.state.segments.at(-1);
  const service = segment?.serviceState;
  if (!segment || !service) return null;
  const lineup = service.side === 'HOME' ? segment.homeLineup : segment.awayLineup;
  return lineup[service.playerIndex] ?? null;
}

/** Both sides' players in the relay segment being played now. */
function relayPlayersOnCourt(match: MatchSummary): string[] {
  if (match.status !== 'IN_PROGRESS' || !match.relay) return [];
  const { activeSegment, state } = match.relay;
  const segment = state.segments.find((item) => item.segmentNumber === activeSegment);
  return segment ? [...segment.homeLineup, ...segment.awayLineup] : [];
}

/** List cards print a score once there is one: results, and every match while it is live. */
export const hasCardScore = (match: MatchSummary): boolean =>
  showsScore(match) || (match.status === 'IN_PROGRESS' && match.resultType !== 'WALKOVER' && !match.scoreHidden);

/**
 * The score-bearing fields of a public match card. Shared by the server render and the
 * browser, which patches a single card in place when that match changes rather than
 * re-rendering the whole page for every rally.
 */
export function liveScoreFields(match: MatchSummary): LiveScoreFields {
  const { home, away } = scoreOf(match);
  return {
    status: match.status,
    score: hasCardScore(match) ? `${home}–${away}${isTie(match) ? ' partai' : match.relay ? ' poin' : ''}` : null,
    sets:
      match.resultType === 'WALKOVER' || isTie(match) || match.relay
        ? []
        : (match.sets ?? []).map((set) => ({ home: set.homeScore, away: set.awayScore, live: set.status === 'IN_PROGRESS' })),
    serviceState: match.status === 'IN_PROGRESS' ? match.sets?.find((set) => set.status === 'IN_PROGRESS')?.serviceState ?? null : null,
    servingId: relayServer(match),
    onCourt: relayPlayersOnCourt(match),
    updatedAt: match.updatedAt ?? null,
    startedAt: match.startedAt ?? null,
    completedAt: match.completedAt ?? null,
    winner:
      match.winnerTeamId && match.winnerTeamId === match.homeTeamId
        ? 'home'
        : match.winnerTeamId && match.winnerTeamId === match.awayTeamId
          ? 'away'
          : null,
  };
}
