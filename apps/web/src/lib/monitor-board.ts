import type { ScorerMatch, ServiceState } from '@tournament/contracts';

/** What a court's board needs of a match's score, from whichever source is newest. */
export interface BoardScore {
  revision: number;
  status: ScorerMatch['status'];
  homeSetsWon: number;
  awaySetsWon: number;
  winnerTeamId: string | null;
  /** For the match clock; events do not carry it, so it is kept from the last full read. */
  startedAt?: string | null;
  completedAt?: string | null;
  sets: BoardSet[];
  /** A relay's running segment; its cumulative points are the one entry of `sets`. */
  segment?: { number: number; target: number; waiting: boolean } | null;
  /** Who of each squad plays that segment; absent between segments. */
  players?: Record<BoardSide, string[]> | null;
}

export interface BoardSet {
  setNumber: number;
  homeScore: number;
  awayScore: number;
  status: string;
  serviceState?: ServiceState | null;
}

export type BoardSide = 'home' | 'away';

/** The game being played, or the last one when none is (between games, or finished). */
export function activeGame(sets: readonly BoardSet[]): BoardSet | null {
  return sets.find((set) => set.status === 'IN_PROGRESS') ?? sets.at(-1) ?? null;
}

/**
 * The side whose names and points light up: the side that won the last rally (in
 * badminton, the side now serving); between games the game's winner; once the match is
 * over, the match's winner. None before the first rally.
 */
export function markedSide(score: BoardScore, teams: { homeTeamId: string | null; awayTeamId: string | null }): BoardSide | null {
  if (score.status === 'COMPLETED') {
    if (score.winnerTeamId !== null && score.winnerTeamId === teams.homeTeamId) return 'home';
    if (score.winnerTeamId !== null && score.winnerTeamId === teams.awayTeamId) return 'away';
    return null;
  }
  const active = activeGame(score.sets);
  if (active === null) return null;
  if (active.status === 'COMPLETED') {
    if (active.homeScore === active.awayScore) return null;
    return active.homeScore > active.awayScore ? 'home' : 'away';
  }
  if (active.homeScore + active.awayScore === 0) return null;
  const service = active.serviceState;
  return service?.side === 'HOME' ? 'home' : service?.side === 'AWAY' ? 'away' : null;
}

/**
 * A relay as the board draws a match: the cumulative points as one running "game", the
 * segment they are being played in and, while it runs, who is on court. Null for any
 * other match.
 */
export function relayBoard(match: Pick<ScorerMatch, 'relay' | 'status'>): Pick<BoardScore, 'sets' | 'segment' | 'players'> | null {
  const relay = match.relay;
  if (!relay) return null;
  const number = relay.activeSegment ?? Math.max(relay.state.segments.length, 1);
  const segment = relay.canScore ? relay.state.segments.at(-1) : undefined;
  const names = new Map([...relay.rosters.home, ...relay.rosters.away].map((player) => [player.id, player.name]));
  const named = (ids: readonly string[]) => ids.map((id) => names.get(id) ?? 'Pemain');
  return {
    sets: [{ setNumber: number, homeScore: relay.homeScore, awayScore: relay.awayScore, status: 'IN_PROGRESS', serviceState: relay.state.segments.at(-1)?.serviceState ?? null }],
    segment: {
      number,
      target: relay.state.configuration.checkpoints[number - 1] ?? 0,
      waiting: relay.activeSegment !== null && !relay.canScore,
    },
    players: segment ? { home: named(segment.homeLineup), away: named(segment.awayLineup) } : null,
  };
}

/**
 * Three a side cannot be told one by one on the board's big line, so the squad takes that line
 * and the three players share the small line under it.
 */
export function isTrio(players: readonly string[] | null | undefined): boolean {
  return (players?.length ?? 0) > 2;
}

/** The header's game label: "GIM 2", "GIM 2 SELESAI" between games, "SELESAI" at the end. */
export function gameLabel(score: BoardScore): string {
  if (score.status === 'COMPLETED') return 'SELESAI';
  if (score.segment) return `SEGMEN ${score.segment.number} · ${score.segment.waiting ? 'MENUNGGU PEMAIN' : `TARGET ${score.segment.target}`}`;
  const active = activeGame(score.sets);
  if (active === null) return '';
  return `GIM ${active.setNumber}${active.status === 'COMPLETED' ? ' SELESAI' : ''}`;
}

/** The board's content is about 50u tall for 100u wide; this is its height over its width. */
export const STAGE_RATIO = 1 / 2;

/** The same for a strip, one of three courts stacked on a wide screen (a third of 16:9). */
export const STRIP_RATIO = 0.1875;

/**
 * Three courts on a wide screen stack as full-width strips: a grid of four would leave a
 * hole, and a strip gives long names twice the room.
 */
export const stacksAsStrips = (count: number, width: number, height: number): boolean => count === 3 && width >= height * 1.5;

/**
 * How many columns show `count` boards biggest in an area of this size: each board keeps
 * its wide shape, so the best split is the one that leaves the largest stage per board.
 * With a tie, fewer columns (a board reads better wide).
 */
export function bestColumns(count: number, width: number, height: number): number {
  if (count <= 1 || width <= 0 || height <= 0) return 1;
  let best = 1;
  let bestScale = 0;
  for (let columns = 1; columns <= count; columns += 1) {
    const rows = Math.ceil(count / columns);
    const scale = Math.min(width / columns, height / rows / STAGE_RATIO);
    if (scale > bestScale + 1e-6) {
      best = columns;
      bestScale = scale;
    }
  }
  return best;
}
