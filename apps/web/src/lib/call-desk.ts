import type { CallDesk, RealtimeChangeEvent, RealtimeMatchScore } from '@tournament/contracts';

type MatchEvent = Extract<RealtimeChangeEvent, { type: 'match.changed' }>;
type DeskCourt = CallDesk['courts'][number];

/** The newest score heard for each match on court. */
export type DeskScores = Record<string, { revision: number; score: RealtimeMatchScore }>;

/** A call (or a place in a court's line) the server accepted but the desk has not read back yet. */
export interface Placement {
  kind: 'call' | 'queue';
  matchId: string;
  courtId: string;
  revision: number;
  calledAt: string | null;
  /** How many reads of the desk had started when it was accepted. */
  asked: number;
}

/** A point on a match already shown on that court changes nothing else on the desk. */
export function isScoreOnly(desk: CallDesk, event: MatchEvent): boolean {
  return (
    event.score?.status === 'IN_PROGRESS' &&
    // A relay's points are not in the event: they need a read.
    !event.score.relay &&
    desk.courts.some((court) => court.id === event.score!.courtId && court.playing?.id === event.matchId)
  );
}

export function applyScores(desk: CallDesk, scores: DeskScores): CallDesk {
  return {
    ...desk,
    courts: desk.courts.map((court) => {
      const playing = court.playing;
      const heard = playing ? scores[playing.id] : undefined;
      if (!playing || !heard || heard.revision <= playing.revision) return court;
      const { score } = heard;
      return {
        ...court,
        playing: {
          ...playing,
          revision: heard.revision,
          homeSetsWon: score.homeSetsWon,
          awaySetsWon: score.awaySetsWon,
          sets: score.sets.map((set) => ({ winner: null, ...playing.sets?.find((known) => known.setNumber === set.setNumber), ...set })),
        },
      };
    }),
  };
}

export function applyPlacements(desk: CallDesk, placements: readonly Placement[]): CallDesk {
  return placements.reduce(applyPlacement, desk);
}

function applyPlacement(desk: CallDesk, placement: Placement): CallDesk {
  const { matchId, courtId } = placement;
  // Already started: what the server says about it is newer than this.
  if (desk.courts.some((court) => court.playing?.id === matchId)) return desk;
  const match =
    desk.queue.find((item) => item.id === matchId) ??
    desk.courts.flatMap((court) => court.queued).find((item) => item.id === matchId) ??
    desk.courts.map((court) => court.waiting).find((item) => item?.id === matchId);
  const target = desk.courts.find((court) => court.id === courtId);
  if (!match || !target) return desk;
  const placed = {
    ...match,
    courtId,
    calledAt: placement.calledAt,
    revision: placement.revision,
    context: { ...match.context, court: { id: courtId, name: target.name } },
  };
  const busy = 'busy' in match ? (match.busy as string | null) : null;
  const courts: DeskCourt[] = desk.courts.map((court) => {
    const queued = court.queued.filter((item) => item.id !== matchId);
    const waiting = court.waiting?.id === matchId ? null : court.waiting;
    if (court.id !== courtId) return { ...court, queued, waiting };
    return placement.kind === 'call'
      ? { ...court, queued, waiting: placed }
      : { ...court, waiting, queued: [...queued, { ...placed, busy }] };
  });
  return { courts, queue: desk.queue.filter((item) => item.id !== matchId) };
}

type Callable = { busy: string | null; context: { homeTeam: unknown; awayTeam: unknown } };

/** A court nobody plays on, waits on, or has closed. */
export const isFreeCourt = (court: DeskCourt): boolean =>
  court.status !== 'UNAVAILABLE' && court.playing === null && court.waiting === null;

/** Both sides known and nobody of them on another court: the desk could call it right now. */
export const isCallable = (match: Callable): boolean =>
  match.busy === null && match.context.homeTeam !== null && match.context.awayTeam !== null;

/**
 * What "Isi otomatis" (filling the empty courts) does, in the order the desk lists things:
 * - a free court with matches lined up for it calls its first one (the desk's own choice is kept),
 *   or is left alone while that one cannot be called yet;
 * - the other free courts take the next callable matches of `queue`, one each.
 */
export function fillPlan<Match extends Callable>(courts: readonly DeskCourt[], queue: readonly Match[]) {
  const free = courts.filter(isFreeCourt);
  const lined = free.filter((court) => court.queued.length > 0);
  const drafts = lined.filter((court) => isCallable(court.queued[0]!));
  const open = free.filter((court) => court.queued.length === 0);
  const pool = queue.filter(isCallable);
  return { drafts, open, pool, count: drafts.length + Math.min(open.length, pool.length) };
}
