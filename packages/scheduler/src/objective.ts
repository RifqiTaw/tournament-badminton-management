import { formatInstant, msToMinutes } from './instant.js';
import type { Booking, PlanState } from './slot-search.js';
import type { PreparedInput } from './solver-input.js';
import type { ObjectiveWeights, QualityMetrics } from './solver-types.js';

/**
 * The soft objective. Hard constraints are never part of it: every plan it is asked
 * to score is already feasible. Plans are compared lexicographically — fewer
 * unscheduled items first, then the weighted soft cost — so no soft gain can ever
 * justify leaving an item out.
 *
 * Plans of equal soft cost are told apart by the sum of their start times (earlier
 * wins). The search still walks across such plateaus — a move that is no worse in
 * (unscheduled, soft cost) is accepted — but the plan it returns is the best by all three.
 *
 * Metrics (all minutes; "window" = a planning window, or the horizon without them):
 * - makespan: window minutes elapsed until the last booking ends. Nights and breaks
 *   between sessions do not count, so a multi-day plan is not dominated by them.
 * - resource idle: on each exclusive resource, within each window it is used in, the
 *   time from the window's start (or the horizon's, if later) to its first booking, plus
 *   the time between consecutive bookings beyond the required changeover. A gap across
 *   a break is not idle, and neither is a resource left unused for a whole window.
 * - participant wait: for each known participant, the time between consecutive
 *   bookings in the same window beyond the minimum rest.
 * - utilisation imbalance: population standard deviation of booked minutes per
 *   available resource.
 * - lateness: minutes past each item's `dueAt`.
 * - changed assignments: items whose booking differs from their existing one.
 * - displacement: minutes each kept booking moves; resource changes: bookings moved to
 *   another resource (both 0-weighted unless a caller asks, e.g. a live replan).
 */

export interface Score {
  readonly unscheduled: number;
  readonly softCost: number;
  /** Tie-break only: the sum of placed starts. Among equal plans, earlier is better. */
  readonly startSum: number;
}

const EPSILON = 1e-9;

export function isBetter(candidate: Score, incumbent: Score): boolean {
  if (candidate.unscheduled !== incumbent.unscheduled) return candidate.unscheduled < incumbent.unscheduled;
  if (Math.abs(candidate.softCost - incumbent.softCost) > EPSILON) return candidate.softCost < incumbent.softCost;
  return candidate.startSum < incumbent.startSum;
}

export function isNotWorse(candidate: Score, incumbent: Score): boolean {
  return candidate.unscheduled < incumbent.unscheduled || (candidate.unscheduled === incumbent.unscheduled && candidate.softCost <= incumbent.softCost + EPSILON);
}

function windowIndex(input: PreparedInput, time: number): number {
  const windows = input.metricWindows;
  let low = 0;
  let high = windows.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const window = windows[middle]!;
    if (time < window.start) high = middle - 1;
    else if (time >= window.end) low = middle + 1;
    else return middle;
  }
  return -1;
}

/**
 * Gaps beyond `allowance` between consecutive bookings that start in the same window,
 * and with `leading`, the time before the first booking of each window.
 */
function waste(input: PreparedInput, list: readonly Booking[], allowance: number, leading: boolean): number {
  if (list.length === 0) return 0;
  const sorted = [...list].sort((left, right) => left.start - right.start || left.end - right.end);
  let total = 0;
  if (leading) {
    let previousWindow = -1;
    for (const booking of sorted) {
      const window = windowIndex(input, booking.start);
      if (window < 0 || window === previousWindow) continue;
      previousWindow = window;
      total += Math.max(0, booking.start - Math.max(input.metricWindows[window]!.start, input.horizonStart));
    }
  }
  for (let index = 1; index < sorted.length; index += 1) {
    const previous = sorted[index - 1]!;
    const current = sorted[index]!;
    const gap = current.start - previous.end - allowance;
    if (gap <= 0) continue;
    const window = windowIndex(input, previous.start);
    if (window >= 0 && window === windowIndex(input, current.start)) total += gap;
  }
  return total;
}

export function measure(input: PreparedInput, state: PlanState, weights: ObjectiveWeights, placeable: readonly string[]): QualityMetrics {
  const bookings = [...state.bookings.values()];
  const placedItems = placeable.filter((id) => state.bookings.has(id)).length;

  let lastEnd = Number.NEGATIVE_INFINITY;
  for (const booking of bookings) lastEnd = Math.max(lastEnd, booking.end);
  let makespan = 0;
  if (bookings.length > 0) {
    for (const window of input.metricWindows) makespan += Math.max(0, Math.min(window.end, lastEnd) - window.start);
  }

  let idle = 0;
  const busy: number[] = [];
  for (const resourceId of input.resourceIds) {
    const resource = input.resources.get(resourceId)!;
    const list = state.onResource(resourceId);
    if (resource.exclusive) idle += waste(input, list, input.changeoverMs, true);
    if (resource.available) busy.push(list.reduce((sum, booking) => sum + (booking.end - booking.start), 0));
  }
  const mean = busy.length === 0 ? 0 : busy.reduce((sum, value) => sum + value, 0) / busy.length;
  const imbalance = busy.length === 0 ? 0 : Math.sqrt(busy.reduce((sum, value) => sum + (value - mean) ** 2, 0) / busy.length);

  const participants = new Set<string>();
  for (const item of input.items) {
    if (state.bookings.has(item.id)) for (const participant of item.participants) participants.add(participant);
  }
  let wait = 0;
  for (const participant of [...participants].sort()) wait += waste(input, state.ofParticipant(participant), input.restMs, false);

  let lateness = 0;
  let changed = 0;
  let displacement = 0;
  let resourceChanges = 0;
  for (const item of input.items) {
    const booking = state.bookings.get(item.id);
    if (booking !== undefined && item.due !== null) lateness += Math.max(0, booking.end - item.due);
    const current = item.current;
    if (booking === undefined ? current !== null : current === null || current.resourceId !== booking.resourceId || current.start !== booking.start || current.end !== booking.end) changed += 1;
    if (booking !== undefined && current !== null) {
      displacement += Math.abs(booking.start - current.start);
      if (booking.resourceId !== current.resourceId) resourceChanges += 1;
    }
  }

  const metrics = {
    makespanMinutes: msToMinutes(makespan),
    resourceIdleMinutes: msToMinutes(idle),
    participantWaitMinutes: msToMinutes(wait),
    utilizationImbalanceMinutes: msToMinutes(imbalance),
    latenessMinutes: msToMinutes(lateness),
    changedAssignments: changed,
    displacementMinutes: msToMinutes(displacement),
    resourceChanges,
  };
  const softCost =
    weights.makespan * metrics.makespanMinutes +
    weights.resourceIdle * metrics.resourceIdleMinutes +
    weights.participantWait * metrics.participantWaitMinutes +
    weights.utilizationImbalance * metrics.utilizationImbalanceMinutes +
    weights.lateness * metrics.latenessMinutes +
    weights.changedAssignments * metrics.changedAssignments +
    weights.displacement * metrics.displacementMinutes +
    weights.resourceChanges * metrics.resourceChanges;

  return {
    placeableItems: placeable.length,
    placedItems,
    unscheduledItems: placeable.length - placedItems,
    fixedItems: bookings.filter((booking) => booking.fixed).length,
    lastEnd: bookings.length === 0 ? null : formatInstant(lastEnd),
    ...metrics,
    softCost,
  };
}
