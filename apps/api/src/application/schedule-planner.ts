/**
 * Lays matches out over courts and time slots for the tournament-wide auto scheduler.
 *
 * Time is cut into slots of `slotMs` (match length plus buffer) from `startAt`. Each
 * slot fills its courts in order with the first queued match that may be played then:
 *
 * - no player is on two courts at once, and each player rests `restSlots` slots
 *   between matches (players, not teams, so someone entered in two categories is
 *   covered too);
 * - a court or player already booked outside this plan is respected;
 * - a phase (the group stage, then each knockout round) starts only after every
 *   earlier phase of its category has started and run its course.
 *
 * Picking "the first eligible" rather than "the next" keeps courts busy: when the head
 * of the queue must wait (a resting team, a round that has not finished), a later
 * match takes the court instead of leaving it empty.
 */

export interface PlannableMatch {
  readonly id: string;
  readonly categoryId: string;
  readonly matchNumber: number;
  /** Ordered: lower phases must be played before higher ones within a category. */
  readonly phase: number;
  readonly playerIds: readonly string[];
  /**
   * For a knockout match: how many rounds from the end its round is (1 = the final,
   * 2 = the semifinal, …). Null for anything else (group stage), which no session
   * ever holds back.
   */
  readonly roundsFromFinal?: number | null;
}

export interface ExternalBooking {
  readonly courtId: string | null;
  readonly categoryId: string;
  readonly phase: number;
  readonly startMs: number;
  readonly playerIds: readonly string[];
}

export interface PlanInput {
  readonly matches: readonly PlannableMatch[];
  /** Category priority order. */
  readonly categoryIds: readonly string[];
  readonly courtIds: readonly string[];
  /**
   * Playing sessions in time order (each day may start and end differently, and a day
   * may have two sessions around a break). A match must end by its session's end;
   * whatever does not fit moves to the next session. `endMs: null` runs on.
   */
  readonly sessions: readonly {
    readonly startMs: number;
    readonly endMs: number | null;
    /** The categories that play in this session; omitted means all of them. */
    readonly categoryIds?: readonly string[];
    /**
     * Keeps the last N knockout rounds of every category out of this session
     * (1 = no final, 2 = no semifinal or final, …); they wait for a later session.
     * Omitted or 0 holds nothing back.
     */
    readonly holdBackFinalRounds?: number;
  }[];
  readonly durationMs: number;
  readonly bufferMs: number;
  readonly restSlots: number;
  readonly mode: 'SEQUENTIAL' | 'INTERLEAVED';
  readonly external: readonly ExternalBooking[];
  /** Safety stop for inputs that can never be placed. */
  readonly maxSlots?: number;
}

export interface PlannedSlot {
  readonly matchId: string;
  readonly courtId: string;
  readonly startMs: number;
}

export interface PlanResult {
  readonly assignments: readonly PlannedSlot[];
  readonly unplaced: readonly string[];
}

/** The queue order: categories one after another, or taking turns. */
function queueOrder(input: PlanInput): PlannableMatch[] {
  const byCategory = input.categoryIds.map((categoryId) =>
    input.matches
      .filter((match) => match.categoryId === categoryId)
      .sort((a, b) => a.phase - b.phase || a.matchNumber - b.matchNumber),
  );
  if (input.mode === 'SEQUENTIAL') return byCategory.flat();
  const queue: PlannableMatch[] = [];
  const longest = Math.max(0, ...byCategory.map((list) => list.length));
  for (let index = 0; index < longest; index += 1) {
    for (const list of byCategory) {
      const match = list[index];
      if (match !== undefined) queue.push(match);
    }
  }
  return queue;
}

export function planSchedule(input: PlanInput): PlanResult {
  const slotMs = input.durationMs + input.bufferMs;
  const restMs = input.restSlots * slotMs;
  const pending = queueOrder(input);
  const assignments: PlannedSlot[] = [];

  // Start times per player and per court, external bookings included.
  const playerStarts = new Map<string, number[]>();
  const courtStarts = new Map<string, number[]>();
  const remember = (map: Map<string, number[]>, key: string, startMs: number) => {
    const list = map.get(key);
    if (list) list.push(startMs);
    else map.set(key, [startMs]);
  };
  // Latest start per category and phase, to hold later phases back.
  const phaseStarts = new Map<string, Map<number, number>>();
  const notePhase = (categoryId: string, phase: number, startMs: number) => {
    const phases = phaseStarts.get(categoryId) ?? new Map<number, number>();
    phases.set(phase, Math.max(phases.get(phase) ?? -Infinity, startMs));
    phaseStarts.set(categoryId, phases);
  };
  for (const booking of input.external) {
    for (const playerId of booking.playerIds) remember(playerStarts, playerId, booking.startMs);
    if (booking.courtId !== null) remember(courtStarts, booking.courtId, booking.startMs);
    notePhase(booking.categoryId, booking.phase, booking.startMs);
  }

  const courtFree = (courtId: string, startMs: number) =>
    (courtStarts.get(courtId) ?? []).every((other) => Math.abs(other - startMs) >= input.durationMs);
  const playerFree = (playerId: string, startMs: number) =>
    (playerStarts.get(playerId) ?? []).every((other) => Math.abs(other - startMs) >= input.durationMs + restMs);
  const phaseReady = (match: PlannableMatch, startMs: number) => {
    // Every earlier phase must be fully queued already…
    if (pending.some((other) => other.categoryId === match.categoryId && other.phase < match.phase)) return false;
    // …and finished: its last match started at least one match length earlier.
    for (const [phase, lastStart] of phaseStarts.get(match.categoryId) ?? []) {
      if (phase < match.phase && startMs < lastStart + input.durationMs) return false;
    }
    return true;
  };

  // Every slot start, session by session, until the sessions or the safety stop run out.
  function* slotStarts(): Generator<{ startMs: number; allowed: ReadonlySet<string> | null; holdBack: number }> {
    let count = 0;
    for (const session of input.sessions) {
      const allowed = session.categoryIds === undefined ? null : new Set(session.categoryIds);
      const holdBack = session.holdBackFinalRounds ?? 0;
      for (let startMs = session.startMs; session.endMs === null || startMs + input.durationMs <= session.endMs; startMs += slotMs) {
        if (count++ >= (input.maxSlots ?? 10_000)) return;
        yield { startMs, allowed, holdBack };
      }
    }
  }

  for (const { startMs, allowed, holdBack } of slotStarts()) {
    if (pending.length === 0) break;
    // Players placed in this slot: a pending match is checked against them via playerFree.
    for (const courtId of input.courtIds) {
      if (!courtFree(courtId, startMs)) continue;
      const index = pending.findIndex(
        (match) =>
          (allowed === null || allowed.has(match.categoryId)) &&
          (holdBack === 0 || match.roundsFromFinal == null || match.roundsFromFinal > holdBack) &&
          match.playerIds.every((playerId) => playerFree(playerId, startMs)) &&
          phaseReady(match, startMs),
      );
      if (index === -1) continue;
      const [match] = pending.splice(index, 1);
      if (match === undefined) continue;
      assignments.push({ matchId: match.id, courtId, startMs });
      remember(courtStarts, courtId, startMs);
      for (const playerId of match.playerIds) remember(playerStarts, playerId, startMs);
      notePhase(match.categoryId, match.phase, startMs);
    }
  }

  return { assignments, unplaced: pending.map((match) => match.id) };
}
