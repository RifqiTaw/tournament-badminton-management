import type { PreparedInput, PreparedItem } from './solver-input.js';

/**
 * The working plan and the slot search over it.
 *
 * Every hard constraint is expressed as a set of forbidden *start times* for the item
 * being placed (duration d), each an open interval (lo, hi):
 *
 * - a booking [s, e) on the same exclusive resource, with changeover c: (s − d − c, e + c)
 * - a booking [s, e) of a shared participant, with rest r:              (s − d − r, e + r)
 * - an unavailable time [s, e) of the resource:                          (s − d, e)
 *
 * Half-open intervals make the boundaries themselves allowed: an item may start exactly
 * when another ends (plus the gap). Planning windows, the release time and dependencies
 * bound the start from both sides. The feasible starts are then the windows minus the
 * union of forbidden intervals — found by one sweep over the sorted intervals, so the
 * search jumps from boundary to boundary instead of scanning minute by minute:
 * O(k log k) for k relevant bookings, and it always terminates (the candidate start
 * strictly increases at every jump).
 */

export interface Booking {
  readonly itemId: string;
  readonly resourceId: string;
  readonly start: number;
  readonly end: number;
  /** An existing booking the solver may not move. */
  readonly fixed: boolean;
}

function add(map: Map<string, Booking[]>, key: string, booking: Booking) {
  const list = map.get(key);
  if (list === undefined) map.set(key, [booking]);
  else list.push(booking);
}

function drop(map: Map<string, Booking[]>, key: string, itemId: string) {
  const list = map.get(key);
  if (list === undefined) return;
  const index = list.findIndex((booking) => booking.itemId === itemId);
  if (index >= 0) list.splice(index, 1);
}

export class PlanState {
  readonly bookings: Map<string, Booking>;
  private readonly byResource: Map<string, Booking[]>;
  private readonly byParticipant: Map<string, Booking[]>;
  /** Bookings of unresolved items under each of their possible future participants. */
  private readonly softByParticipant: Map<string, Booking[]>;

  constructor(private readonly input: PreparedInput, source?: PlanState) {
    const copy = (map: Map<string, Booking[]>) => new Map([...map].map(([key, list]) => [key, [...list]]));
    this.bookings = source === undefined ? new Map() : new Map(source.bookings);
    this.byResource = source === undefined ? new Map() : copy(source.byResource);
    this.byParticipant = source === undefined ? new Map() : copy(source.byParticipant);
    this.softByParticipant = source === undefined ? new Map() : copy(source.softByParticipant);
  }

  clone(): PlanState {
    return new PlanState(this.input, this);
  }

  place(item: PreparedItem, resourceId: string, start: number, end: number, fixed: boolean): void {
    const booking: Booking = { itemId: item.id, resourceId, start, end, fixed };
    this.bookings.set(item.id, booking);
    add(this.byResource, resourceId, booking);
    for (const participant of item.participants) add(this.byParticipant, participant, booking);
    for (const candidate of this.input.candidates.get(item.id) ?? []) add(this.softByParticipant, candidate, booking);
  }

  remove(itemId: string): Booking | undefined {
    const booking = this.bookings.get(itemId);
    if (booking === undefined) return undefined;
    const item = this.input.byId.get(itemId)!;
    this.bookings.delete(itemId);
    drop(this.byResource, booking.resourceId, itemId);
    for (const participant of item.participants) drop(this.byParticipant, participant, itemId);
    for (const candidate of this.input.candidates.get(itemId) ?? []) drop(this.softByParticipant, candidate, itemId);
    return booking;
  }

  onResource(resourceId: string): readonly Booking[] {
    return this.byResource.get(resourceId) ?? [];
  }

  ofParticipant(participantId: string): readonly Booking[] {
    return this.byParticipant.get(participantId) ?? [];
  }

  softOf(participantId: string): readonly Booking[] {
    return this.softByParticipant.get(participantId) ?? [];
  }
}

/**
 * Which constraints a search applies. The full mode is the only one used to place
 * anything; the relaxed modes exist to explain why an item could not be placed.
 */
export interface SearchMode {
  readonly resourceBookings: 'ALL' | 'FIXED' | 'NONE';
  readonly participantBookings: 'ALL' | 'FIXED' | 'NONE';
  readonly rest: boolean;
  readonly changeover: boolean;
  readonly dependencies: 'ALL' | 'FIXED' | 'NONE';
  /** Keep possible future participants (of unresolved items) apart too. */
  readonly provisional: boolean;
  readonly ignoreParticipant?: string;
}

export const STRICT: SearchMode = { resourceBookings: 'ALL', participantBookings: 'ALL', rest: true, changeover: true, dependencies: 'ALL', provisional: true };
export const KNOWN_ONLY: SearchMode = { ...STRICT, provisional: false };

interface Frame {
  readonly lower: number;
  /** Latest allowed start. */
  readonly upper: number;
  /** Merged, sorted, disjoint open intervals of forbidden starts. */
  readonly forbidden: readonly (readonly [number, number])[];
}

function frame(input: PreparedInput, state: PlanState, item: PreparedItem, resourceId: string, mode: SearchMode): Frame | null {
  const d = item.durationMs;
  let lower = item.earliest;
  let upper = Number.POSITIVE_INFINITY;
  if (mode.dependencies !== 'NONE') {
    for (const edge of input.predecessors.get(item.id) ?? []) {
      const booking = state.bookings.get(edge.predecessorId);
      if (booking === undefined) {
        // A successor may not be placed before its predecessor is.
        if (mode.dependencies === 'ALL') return null;
        continue;
      }
      if (mode.dependencies === 'FIXED' && !booking.fixed) continue;
      lower = Math.max(lower, booking.end + edge.gapMs);
    }
    for (const edge of input.successors.get(item.id) ?? []) {
      const booking = state.bookings.get(edge.successorId);
      if (booking === undefined || (mode.dependencies === 'FIXED' && !booking.fixed)) continue;
      upper = Math.min(upper, booking.start - edge.gapMs - d);
    }
  }

  const raw: [number, number][] = [];
  const resource = input.resources.get(resourceId);
  if (resource === undefined) return null;
  for (const closure of resource.unavailable) raw.push([closure.start - d, closure.end]);
  const keep = (booking: Booking, level: 'ALL' | 'FIXED' | 'NONE') => booking.itemId !== item.id && level !== 'NONE' && (level === 'ALL' || booking.fixed);
  if (resource.exclusive) {
    const c = mode.changeover ? input.changeoverMs : 0;
    for (const booking of state.onResource(resourceId)) {
      if (keep(booking, mode.resourceBookings)) raw.push([booking.start - d - c, booking.end + c]);
    }
  }
  if (mode.participantBookings !== 'NONE') {
    const r = mode.rest ? input.restMs : 0;
    const level = mode.participantBookings;
    for (const participant of item.participants) {
      if (participant === mode.ignoreParticipant) continue;
      for (const booking of state.ofParticipant(participant)) {
        if (keep(booking, level)) raw.push([booking.start - d - r, booking.end + r]);
      }
    }
    if (mode.provisional) {
      // Possible conflicts: never with an ancestor or descendant (that is a dependency).
      const related = input.related(item.id);
      for (const participant of item.participants) {
        if (participant === mode.ignoreParticipant) continue;
        for (const booking of state.softOf(participant)) {
          if (keep(booking, level) && !related.has(booking.itemId)) raw.push([booking.start - d - r, booking.end + r]);
        }
      }
      for (const candidate of input.candidates.get(item.id) ?? []) {
        if (candidate === mode.ignoreParticipant) continue;
        for (const booking of state.ofParticipant(candidate)) {
          if (keep(booking, level) && !related.has(booking.itemId)) raw.push([booking.start - d - r, booking.end + r]);
        }
      }
    }
  }

  raw.sort((left, right) => left[0] - right[0] || left[1] - right[1]);
  const forbidden: [number, number][] = [];
  for (const [lo, hi] of raw) {
    const last = forbidden[forbidden.length - 1];
    // Open intervals: (a, b) and (b, c) leave b itself allowed, so only true overlaps merge.
    if (last !== undefined && lo < last[1]) last[1] = Math.max(last[1], hi);
    else forbidden.push([lo, hi]);
  }
  return { lower, upper, forbidden };
}

export interface SlotQuery {
  /** How many separate feasible regions to report (in time order). */
  readonly regions: number;
  /** Also report the latest aligned start of each region. */
  readonly latest: boolean;
}

/**
 * Feasible starts of `item` on `resourceId`: the earliest aligned start of each of the
 * first `regions` feasible regions (and, with `latest`, each region's latest aligned
 * start), ascending. Empty when there is none.
 */
export function feasibleStarts(input: PreparedInput, state: PlanState, item: PreparedItem, resourceId: string, mode: SearchMode, query: SlotQuery): number[] {
  const found = frame(input, state, item, resourceId, mode);
  if (found === null) return [];
  const { lower, upper, forbidden } = found;
  const g = input.granularityMs;
  const up = (value: number) => Math.ceil(value / g) * g;
  const down = (value: number) => Math.floor(value / g) * g;
  const d = item.durationMs;
  const starts: number[] = [];
  let regions = 0;
  for (const window of input.windows) {
    // Windows may overlap (the input does not forbid it), so each sweep starts afresh.
    let j = 0;
    const hi = Math.min(window.end - d, upper);
    let t = up(Math.max(window.start, lower));
    while (t <= hi) {
      while (j < forbidden.length && forbidden[j]![1] <= t) j += 1;
      const next = forbidden[j];
      if (next !== undefined && next[0] < t) {
        t = up(next[1]);
        continue;
      }
      starts.push(t);
      if (query.latest) {
        const last = down(next === undefined ? hi : Math.min(hi, next[0]));
        if (last > t) starts.push(last);
      }
      regions += 1;
      if (regions >= query.regions || next === undefined) break;
      t = up(next[1]);
    }
    if (regions >= query.regions) break;
  }
  return starts;
}

/** Whether `item` may start exactly at `start` on `resourceId` (no alignment applied). */
export function feasibleAt(input: PreparedInput, state: PlanState, item: PreparedItem, resourceId: string, start: number, mode: SearchMode): boolean {
  const found = frame(input, state, item, resourceId, mode);
  if (found === null || start < found.lower || start > found.upper) return false;
  const end = start + item.durationMs;
  if (!input.windows.some((window) => window.start <= start && end <= window.end)) return false;
  return !found.forbidden.some(([lo, hi]) => lo < start && start < hi);
}
