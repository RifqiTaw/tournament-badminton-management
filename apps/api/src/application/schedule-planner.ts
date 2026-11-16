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
  readonly startMs: number;
  readonly durationMs: number;
  readonly bufferMs: number;
  readonly restSlots: number;
  readonly mode: 'SEQUENTIAL' | 'INTERLEAVED';
  readonly external: readonly ExternalBooking[];
  /**
   * Length of a playing day from the start's time of day. A match that would end after
   * it moves to the next day at the same start time. Omitted: play runs on.
   */
  readonly dayWindowMs?: number;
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

  const DAY_MS = 86_400_000;
  const maxSlots = input.maxSlots ?? 10_000;
  let day = 0;
  let slotInDay = 0;
  for (let slot = 0; pending.length > 0 && slot < maxSlots; slot += 1, slotInDay += 1) {
    if (input.dayWindowMs !== undefined && slotInDay * slotMs + input.durationMs > input.dayWindowMs) {
      day += 1;
      slotInDay = 0;
    }
    const startMs = input.startMs + day * DAY_MS + slotInDay * slotMs;
    // Players placed in this slot: a pending match is checked against them via playerFree.
    for (const courtId of input.courtIds) {
      if (!courtFree(courtId, startMs)) continue;
      const index = pending.findIndex(
        (match) => match.playerIds.every((playerId) => playerFree(playerId, startMs)) && phaseReady(match, startMs),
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
