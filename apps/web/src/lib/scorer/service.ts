import type { RelayServiceState, ServiceState } from '@tournament/contracts';

type Side = ServiceState['side'];
type Index = 0 | 1;

/** The referee chooses the opening server and receiver; both court positions follow. */
export function chooseService(side: Side, server: Index, receiver: Index, score: { home: number; away: number }): ServiceState {
  const serverRight = (side === 'HOME' ? score.home : score.away) % 2 === 0 ? server : (1 - server) as Index;
  const receiverRight = (side === 'HOME' ? score.home : score.away) % 2 === 0 ? receiver : (1 - receiver) as Index;
  return {
    side,
    playerIndex: server,
    homeRight: side === 'HOME' ? serverRight : receiverRight,
    awayRight: side === 'AWAY' ? serverRight : receiverRight,
  };
}

/** Doubles: the serving pair swaps courts only after winning its own service. */
export function afterRally(current: ServiceState, winner: Side, nextScore: { home: number; away: number }, doubles: { home: boolean; away: boolean }): ServiceState {
  if (winner === current.side) {
    return {
      ...current,
      homeRight: winner === 'HOME' && doubles.home ? (1 - current.homeRight) as Index : current.homeRight,
      awayRight: winner === 'AWAY' && doubles.away ? (1 - current.awayRight) as Index : current.awayRight,
    };
  }
  const right = winner === 'HOME' ? current.homeRight : current.awayRight;
  const isDoubles = winner === 'HOME' ? doubles.home : doubles.away;
  const score = winner === 'HOME' ? nextScore.home : nextScore.away;
  return { ...current, side: winner, playerIndex: isDoubles && score % 2 !== 0 ? (1 - right) as Index : isDoubles ? right : 0 };
}

/**
 * Three a side have no courts to swap: a side keeps its server while it wins, and each time
 * the service comes back to it the next of its three serves (1, 2, 3 as lined up).
 */
export function afterTrioRally(current: RelayServiceState, winner: Side): RelayServiceState {
  if (winner === current.side) return current;
  const key = winner === 'HOME' ? 'home' : 'away';
  const turns = current.turns ?? { home: null, away: null };
  const last = turns[key];
  const playerIndex = last === null ? 0 : (last + 1) % 3;
  return { side: winner, playerIndex, homeRight: 0, awayRight: 0, turns: { ...turns, [key]: playerIndex } };
}

/**
 * Takes the point at `index` out of a game and works out who serves now, as if that rally
 * had never been played: back to who served just before it, then the later rallies again.
 * `before[i]` is the service just before point `i`. Null when that is not known (an older
 * phone's history, or service chosen again after that point): the caller keeps what it has.
 */
export function withoutPoint(
  taps: readonly Side[],
  before: readonly (ServiceState | null)[],
  index: number,
  doubles: { home: boolean; away: boolean },
  /** The score when this history began (0-0 unless the phone joined mid-game). */
  base: { home: number; away: number } = { home: 0, away: 0 },
): { taps: Side[]; before: (ServiceState | null)[]; serviceState: ServiceState } | null {
  const start = before[index];
  if (before.length !== taps.length || index < 0 || index >= taps.length || !start) return null;
  const rest = taps.filter((_, at) => at !== index);
  const kept = before.slice(0, index);
  const prefixHome = rest.slice(0, index).filter((side) => side === 'HOME').length;
  let home = base.home + prefixHome;
  let away = base.away + index - prefixHome;
  let state = start;
  for (const side of rest.slice(index)) {
    kept.push(state);
    if (side === 'HOME') home += 1;
    else away += 1;
    state = afterRally(state, side, { home, away }, doubles);
  }
  return { taps: rest, before: kept, serviceState: state };
}
