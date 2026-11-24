import type { ServiceState } from '@tournament/contracts';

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
