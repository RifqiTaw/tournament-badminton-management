import { formatInstant, msToMinutes } from './instant.js';
import { compareText } from './model.js';
import { isBetter, isNotWorse, measure, type Score } from './objective.js';
import { SeededRandom } from './random.js';
import { feasibleAt, feasibleStarts, KNOWN_ONLY, PlanState, STRICT, type SearchMode } from './slot-search.js';
import { prepareInput, resolveOptions, type PreparedInput, type PreparedItem } from './solver-input.js';
import {
  SOLVER_NAME,
  SOLVER_VERSION,
  type QualityMetrics,
  type ResolvedSolverOptions,
  type SolverAssignment,
  type SolverInput,
  type SolverInputIssue,
  type SolverOptions,
  type SolverResult,
  type SolverStatistics,
  type UnscheduledItem,
  type UnscheduledReason,
} from './solver-types.js';
import type { ScheduledItem, ScheduleValidationResult } from './types.js';
import { validateSchedule, validateScheduleChange } from './validator.js';

/**
 * `generateSchedule` — deterministic construction plus seeded local search.
 *
 * 1. Normalise (sorted by id: input order cannot matter) and keep fixed bookings.
 * 2. Greedy construction: items in a stable priority order that respects dependencies,
 *    each placed at its earliest feasible start over all eligible resources.
 * 3. Local search: seeded moves (relocate, swap, chain shift, ruin-and-recreate) on a
 *    copy of the plan; every placement goes through the same feasibility search, so a
 *    move can never break a hard constraint. A move is kept when it is no worse
 *    (lexicographically: unscheduled items, then soft cost); the best plan seen is
 *    returned, which is the greedy plan when nothing better was found.
 * 4. The validator checks the final plan against the existing bookings. Anything it
 *    refuses is taken out again (never expected; counted in the statistics).
 * 5. Every item left unscheduled gets structured reasons, proven or heuristic.
 */

type MoveKind = keyof SolverStatistics['movesTried'];

interface Slot {
  readonly resourceId: string;
  readonly start: number;
}

class Solver {
  readonly rng: SeededRandom;
  evaluations = 0;
  constructionEvaluations = 0;
  objectiveEvaluations = 0;
  provisionalFallbacks = 0;
  readonly modes: readonly SearchMode[];
  /** Items the solver may place, in construction order (dependencies first). */
  readonly order: readonly PreparedItem[];
  readonly orderIndex: ReadonlyMap<string, number>;
  readonly placeable: readonly string[];
  readonly staticReasons = new Map<string, UnscheduledReason[]>();

  constructor(readonly input: PreparedInput, readonly options: ResolvedSolverOptions) {
    this.rng = new SeededRandom(options.seed);
    this.modes = options.provisionalParticipants === 'AVOID' ? [STRICT, KNOWN_ONLY] : [KNOWN_ONLY];
    const placeable: PreparedItem[] = [];
    for (const item of input.items) {
      if (item.fixed) continue;
      if (item.locked) this.reason(item.id, { code: 'LOCKED_UNASSIGNED', certainty: 'PROVEN', message: `Item "${item.id}" is locked without a booking; the solver does not place locked items` });
      else if (!item.durationValid) this.reason(item.id, { code: 'INVALID_DURATION', certainty: 'PROVEN', message: `Item "${item.id}" has no positive, finite duration` });
      else if (input.cycleIds.has(item.id)) this.reason(item.id, { code: 'DEPENDENCY_CYCLE', certainty: 'PROVEN', message: `Item "${item.id}" is part of a dependency cycle, so no order can satisfy it`, relatedItemIds: [...input.cycleIds].filter((id) => id !== item.id).sort(compareText) });
      else placeable.push(item);
    }
    this.order = this.constructionOrder(placeable);
    this.orderIndex = new Map(this.order.map((item, index) => [item.id, index]));
    this.placeable = placeable.map((item) => item.id);
  }

  private reason(id: string, reason: UnscheduledReason) {
    this.staticReasons.set(id, [...(this.staticReasons.get(id) ?? []), reason]);
  }

  /**
   * Kahn's algorithm over the placeable items. Among items whose predecessors are all
   * ordered: higher `priority` first, then lower `sequence`, then the longer remaining
   * dependency chain (critical path, in minutes), then id. O(n log n + e).
   */
  private constructionOrder(items: readonly PreparedItem[]): PreparedItem[] {
    const ids = new Set(items.map((item) => item.id));
    const indegree = new Map(items.map((item) => [item.id, 0]));
    for (const edge of this.input.edges) {
      if (ids.has(edge.predecessorId) && ids.has(edge.successorId)) indegree.set(edge.successorId, indegree.get(edge.successorId)! + 1);
    }
    // Remaining chain: own duration plus the longest chain of successors (memoised DFS on a DAG).
    const tail = new Map<string, number>();
    const tailOf = (id: string): number => {
      const known = tail.get(id);
      if (known !== undefined) return known;
      const stack: { id: string; expanded: boolean }[] = [{ id, expanded: false }];
      while (stack.length > 0) {
        const top = stack[stack.length - 1]!;
        if (tail.has(top.id)) {
          stack.pop();
          continue;
        }
        const next = (this.input.successors.get(top.id) ?? []).filter((edge) => ids.has(edge.successorId));
        if (!top.expanded) {
          top.expanded = true;
          for (const edge of next) if (!tail.has(edge.successorId)) stack.push({ id: edge.successorId, expanded: false });
          continue;
        }
        const own = this.input.byId.get(top.id)!.durationMs;
        tail.set(top.id, own + Math.max(0, ...next.map((edge) => edge.gapMs + (tail.get(edge.successorId) ?? 0))));
        stack.pop();
      }
      return tail.get(id)!;
    };
    const compare = (left: PreparedItem, right: PreparedItem) =>
      right.priority - left.priority ||
      left.sequence - right.sequence ||
      tailOf(right.id) - tailOf(left.id) ||
      compareText(left.id, right.id);

    const ready = items.filter((item) => indegree.get(item.id) === 0).sort(compare);
    const order: PreparedItem[] = [];
    while (ready.length > 0) {
      const item = ready.shift()!;
      order.push(item);
      for (const edge of this.input.successors.get(item.id) ?? []) {
        if (!ids.has(edge.successorId)) continue;
        const left = indegree.get(edge.successorId)! - 1;
        indegree.set(edge.successorId, left);
        if (left === 0) {
          const successor = this.input.byId.get(edge.successorId)!;
          let position = 0;
          while (position < ready.length && compare(ready[position]!, successor) <= 0) position += 1;
          ready.splice(position, 0, successor);
        }
      }
    }
    return order;
  }

  score(state: PlanState): Score {
    this.objectiveEvaluations += 1;
    let startSum = 0;
    for (const id of this.placeable) startSum += (state.bookings.get(id)?.start ?? 0) / 60_000;
    return { unscheduled: this.placeable.filter((id) => !state.bookings.has(id)).length, softCost: this.metrics(state).softCost, startSum };
  }

  metrics(state: PlanState): QualityMetrics {
    return measure(this.input, state, this.options.weights, this.placeable);
  }

  /** The earliest start on `resourceId`, or null. */
  private earliest(state: PlanState, item: PreparedItem, resourceId: string, mode: SearchMode): number | null {
    this.evaluations += 1;
    return feasibleStarts(this.input, state, item, resourceId, mode, { regions: 1, latest: false })[0] ?? null;
  }

  /** Idle time a placement would leave on the resource right before it (best fit). */
  private gapBefore(state: PlanState, resourceId: string, start: number): number {
    let latest = Number.NEGATIVE_INFINITY;
    for (const booking of state.onResource(resourceId)) if (booking.end <= start && booking.end > latest) latest = booking.end;
    return start - latest;
  }

  private busy(state: PlanState, resourceId: string): number {
    return state.onResource(resourceId).reduce((sum, booking) => sum + booking.end - booking.start, 0);
  }

  /**
   * Places the item at its earliest feasible start over all eligible resources; ties go
   * to the tightest fit, then the least-booked resource, then the resource id. With
   * `rng`, the runner-up is taken a quarter of the time (diversification).
   */
  placeEarliest(state: PlanState, item: PreparedItem, rng: SeededRandom | null): boolean {
    for (const [index, mode] of this.modes.entries()) {
      const slots: (Slot & { gap: number; busy: number })[] = [];
      for (const resourceId of item.eligible) {
        const start = this.earliest(state, item, resourceId, mode);
        if (start !== null) slots.push({ resourceId, start, gap: this.gapBefore(state, resourceId, start), busy: this.busy(state, resourceId) });
      }
      if (slots.length === 0) continue;
      slots.sort((left, right) => left.start - right.start || left.gap - right.gap || left.busy - right.busy || compareText(left.resourceId, right.resourceId));
      const chosen = rng !== null && slots.length > 1 && rng.next() < 0.25 ? slots[1]! : slots[0]!;
      state.place(item, chosen.resourceId, chosen.start, chosen.start + item.durationMs, false);
      if (index > 0) this.provisionalFallbacks += 1;
      return true;
    }
    return false;
  }

  construct(): PlanState {
    const state = new PlanState(this.input);
    for (const item of this.input.items) {
      if (item.fixed && item.current !== null) state.place(item, item.current.resourceId, item.current.start, item.current.end, true);
    }
    const before = this.evaluations;
    for (const item of this.order) this.placeEarliest(state, item, null);
    this.constructionEvaluations = this.evaluations - before;
    return state;
  }

  /** Unplaces any placed item with an unplaced predecessor (in dependency order). */
  repair(state: PlanState): void {
    for (const item of this.order) {
      if (!state.bookings.has(item.id)) continue;
      if ((this.input.predecessors.get(item.id) ?? []).some((edge) => !state.bookings.has(edge.predecessorId))) state.remove(item.id);
    }
  }

  private placedMovable(state: PlanState): PreparedItem[] {
    return this.order.filter((item) => state.bookings.has(item.id));
  }

  private relocate(state: PlanState): boolean {
    const placed = this.placedMovable(state);
    if (placed.length === 0) return false;
    const item = this.rng.pick(placed);
    const old = state.remove(item.id)!;
    let candidates: Slot[] = [];
    for (const mode of this.modes) {
      for (const resourceId of item.eligible) {
        this.evaluations += 1;
        for (const start of feasibleStarts(this.input, state, item, resourceId, mode, { regions: 3, latest: true })) {
          if (resourceId !== old.resourceId || start !== old.start) candidates.push({ resourceId, start });
        }
      }
      if (candidates.length > 0) break;
    }
    if (candidates.length === 0) {
      state.place(item, old.resourceId, old.start, old.end, false);
      return false;
    }
    candidates = this.rng.shuffle(candidates).slice(0, 6);
    let best: { slot: Slot; score: Score } | null = null;
    for (const slot of candidates) {
      state.place(item, slot.resourceId, slot.start, slot.start + item.durationMs, false);
      const score = this.score(state);
      state.remove(item.id);
      if (best === null || isBetter(score, best.score)) best = { slot, score };
    }
    state.place(item, best!.slot.resourceId, best!.slot.start, best!.slot.start + item.durationMs, false);
    return true;
  }

  private swap(state: PlanState): boolean {
    const placed = this.placedMovable(state);
    if (placed.length < 2) return false;
    const first = this.rng.pick(placed);
    const second = this.rng.pick(placed);
    if (first.id === second.id) return false;
    const a = state.bookings.get(first.id)!;
    const b = state.bookings.get(second.id)!;
    if (a.resourceId === b.resourceId && a.start === b.start) return false;
    if (!first.eligible.includes(b.resourceId) || !second.eligible.includes(a.resourceId)) return false;
    const mode = this.modes[0]!;
    state.remove(first.id);
    state.remove(second.id);
    this.evaluations += 2;
    if (feasibleAt(this.input, state, first, b.resourceId, b.start, mode)) {
      state.place(first, b.resourceId, b.start, b.start + first.durationMs, false);
      if (feasibleAt(this.input, state, second, a.resourceId, a.start, mode)) {
        state.place(second, a.resourceId, a.start, a.start + second.durationMs, false);
        return true;
      }
      state.remove(first.id);
    }
    state.place(first, a.resourceId, a.start, a.end, false);
    state.place(second, b.resourceId, b.start, b.end, false);
    return false;
  }

  /** Moves an item together with everything placed after it in its dependency chain. */
  private chainShift(state: PlanState): boolean {
    const placed = this.placedMovable(state);
    if (placed.length === 0) return false;
    const root = this.rng.pick(placed);
    const chain = new Set<string>([root.id]);
    const queue = [root.id];
    while (queue.length > 0) {
      for (const edge of this.input.successors.get(queue.pop()!) ?? []) {
        if (!chain.has(edge.successorId) && state.bookings.get(edge.successorId)?.fixed === false) {
          chain.add(edge.successorId);
          queue.push(edge.successorId);
        }
      }
    }
    const members = this.order.filter((item) => chain.has(item.id));
    const old = state.bookings.get(root.id)!;
    for (const member of members) state.remove(member.id);
    const options: Slot[] = [];
    for (const resourceId of root.eligible) {
      this.evaluations += 1;
      for (const start of feasibleStarts(this.input, state, root, resourceId, this.modes[0]!, { regions: 3, latest: false })) {
        if (resourceId !== old.resourceId || start !== old.start) options.push({ resourceId, start });
      }
    }
    if (options.length > 0) {
      const slot = this.rng.pick(options);
      state.place(root, slot.resourceId, slot.start, slot.start + root.durationMs, false);
    } else {
      this.placeEarliest(state, root, null);
    }
    for (const member of members) if (member.id !== root.id) this.placeEarliest(state, member, null);
    return true;
  }

  /** Removes a time-neighbourhood of bookings and re-inserts them with every unscheduled item. */
  private ruinRecreate(state: PlanState): boolean {
    const placed = this.placedMovable(state);
    const unscheduled = this.order.filter((item) => !state.bookings.has(item.id));
    if (placed.length === 0 && unscheduled.length === 0) return false;
    const ruined: PreparedItem[] = [];
    if (placed.length > 0) {
      const anchor = state.bookings.get(this.rng.pick(placed).id)!;
      const size = Math.min(placed.length, 2 + this.rng.int(Math.min(6, placed.length)));
      const nearest = [...placed].sort((left, right) => {
        const l = state.bookings.get(left.id)!;
        const r = state.bookings.get(right.id)!;
        return Math.abs(l.start - anchor.start) - Math.abs(r.start - anchor.start) || compareText(left.id, right.id);
      });
      ruined.push(...nearest.slice(0, size));
    }
    for (const item of ruined) state.remove(item.id);
    const reinsert = new Set([...ruined, ...unscheduled].map((item) => item.id));
    for (const item of this.order) if (reinsert.has(item.id)) this.placeEarliest(state, item, this.rng);
    return true;
  }

  search(initial: PlanState, statistics: { iterations: number; accepted: number; improving: number; moves: Record<MoveKind, number>; stop: SolverStatistics['stopReason'] }): PlanState {
    const { maxIterations, maxEvaluations } = this.options.budget;
    if (this.order.length === 0) {
      statistics.stop = 'NO_MOVABLE_ITEMS';
      return initial;
    }
    let current = initial;
    let currentScore = this.score(current);
    let best = current;
    let bestScore = currentScore;
    statistics.stop = 'ITERATION_BUDGET';
    while (statistics.iterations < maxIterations) {
      if (this.evaluations >= maxEvaluations) {
        statistics.stop = 'EVALUATION_BUDGET';
        break;
      }
      statistics.iterations += 1;
      const roll = this.rng.next();
      const kind: MoveKind = roll < 0.35 ? 'RELOCATE' : roll < 0.55 ? 'SWAP' : roll < 0.7 ? 'CHAIN_SHIFT' : 'RUIN_RECREATE';
      statistics.moves[kind] += 1;
      // Moves work on a copy: the incumbent is never modified, so `best` can share it.
      const trial = current.clone();
      const moved = kind === 'RELOCATE' ? this.relocate(trial) : kind === 'SWAP' ? this.swap(trial) : kind === 'CHAIN_SHIFT' ? this.chainShift(trial) : this.ruinRecreate(trial);
      if (!moved) continue;
      this.repair(trial);
      const score = this.score(trial);
      if (!isNotWorse(score, currentScore)) continue;
      current = trial;
      currentScore = score;
      statistics.accepted += 1;
      if (isBetter(score, bestScore)) {
        best = trial;
        bestScore = score;
        statistics.improving += 1;
      }
    }
    return best;
  }

  // ---------------------------------------------------------------------------
  // Final validation
  // ---------------------------------------------------------------------------

  proposal(state: PlanState): ScheduledItem[] {
    return this.input.validation.items.map((item) => {
      const booking = state.bookings.get(item.id);
      return booking === undefined
        ? { ...item, resourceId: null, interval: null }
        : { ...item, resourceId: booking.resourceId, interval: { start: formatInstant(booking.start), end: formatInstant(booking.end) } };
    });
  }

  validate(state: PlanState): ScheduleValidationResult {
    return validateScheduleChange({ ...this.input.validation, baseline: this.input.validation.items, items: this.proposal(state) });
  }

  /** Solver-only rules the validator cannot know: eligibility, horizon, release time. */
  solverRuleBreaches(state: PlanState): string[] {
    const breaches: string[] = [];
    for (const [id, booking] of state.bookings) {
      if (booking.fixed) continue;
      const item = this.input.byId.get(id)!;
      const inWindow = this.input.windows.some((window) => window.start <= booking.start && booking.end <= window.end);
      if (!item.eligible.includes(booking.resourceId) || !inWindow || booking.start < item.earliest || booking.end - booking.start !== item.durationMs) breaches.push(id);
    }
    return breaches;
  }

  // ---------------------------------------------------------------------------
  // Explanations
  // ---------------------------------------------------------------------------

  private anyStart(state: PlanState, item: PreparedItem, mode: SearchMode): boolean {
    return item.eligible.some((resourceId) => feasibleStarts(this.input, state, item, resourceId, mode, { regions: 1, latest: false }).length > 0);
  }

  explain(state: PlanState, item: PreparedItem, rejected: boolean): UnscheduledReason[] {
    const reasons: UnscheduledReason[] = [];
    if (rejected) reasons.push({ code: 'VALIDATION_REJECTED', certainty: 'HEURISTIC', message: `The final validation refused the placement found for "${item.id}"` });

    const missing = (this.input.predecessors.get(item.id) ?? []).filter((edge) => !state.bookings.has(edge.predecessorId)).map((edge) => edge.predecessorId);
    if (missing.length > 0) {
      const proven = missing.every((id) => this.staticReasons.has(id));
      reasons.push({ code: 'DEPENDENCY_UNSCHEDULED', certainty: proven ? 'PROVEN' : 'HEURISTIC', message: `Item "${item.id}" cannot start before predecessor(s) that are not scheduled`, relatedItemIds: [...missing].sort(compareText) });
      return reasons;
    }
    if (item.eligible.length === 0) {
      return [...reasons, { code: 'NO_ELIGIBLE_RESOURCE', certainty: 'PROVEN', message: `Item "${item.id}" has no known, available resource it may use`, ...(item.requestedResources === null ? {} : { resourceIds: item.requestedResources }) }];
    }
    if (this.input.windows.length === 0) {
      return [...reasons, { code: 'NO_PLANNING_WINDOW', certainty: 'PROVEN', message: 'No planning time is left inside the horizon' }];
    }
    if (!this.input.windows.some((window) => window.end - Math.max(window.start, item.earliest) >= item.durationMs)) {
      return [...reasons, { code: 'DURATION_EXCEEDS_WINDOWS', certainty: 'PROVEN', message: `No planning window (after its earliest start) is long enough for "${item.id}" (${msToMinutes(item.durationMs)} minutes)` }];
    }
    const empty = new PlanState(this.input);
    const none: SearchMode = { resourceBookings: 'NONE', participantBookings: 'NONE', rest: false, changeover: false, dependencies: 'NONE', provisional: false };
    if (!this.anyStart(empty, item, none)) {
      return [...reasons, { code: 'RESOURCE_UNAVAILABLE', certainty: 'PROVEN', message: `No eligible resource is free for ${msToMinutes(item.durationMs)} minutes inside a planning window (closures)`, resourceIds: item.eligible }];
    }
    const fixedRelated = [...(this.input.predecessors.get(item.id) ?? []).map((edge) => edge.predecessorId), ...(this.input.successors.get(item.id) ?? []).map((edge) => edge.successorId)].sort(compareText);
    if (!this.anyStart(state, item, { ...none, dependencies: 'FIXED' })) {
      return [...reasons, { code: 'DEPENDENCY_WINDOW', certainty: 'PROVEN', message: `The fixed bookings of "${item.id}"'s predecessors or successors leave it no feasible time`, relatedItemIds: fixedRelated.filter((id) => state.bookings.get(id)?.fixed === true) }];
    }
    const fixedOnly: SearchMode = { resourceBookings: 'FIXED', participantBookings: 'FIXED', rest: true, changeover: true, dependencies: 'FIXED', provisional: false };
    if (!this.anyStart(state, item, fixedOnly)) {
      const blocking = [...state.bookings.values()]
        .filter((booking) => booking.fixed && (item.eligible.includes(booking.resourceId) || this.input.byId.get(booking.itemId)!.participants.some((participant) => item.participants.includes(participant))))
        .map((booking) => booking.itemId)
        .sort(compareText);
      return [...reasons, { code: 'LOCKED_BOOKING_CONFLICT', certainty: 'PROVEN', message: `Fixed (locked or in-progress) bookings leave "${item.id}" no feasible time`, relatedItemIds: blocking.slice(0, 20) }];
    }

    // Heuristic: which constraint, relaxed on its own against the plan found, makes room.
    const base = KNOWN_ONLY;
    if (this.anyStart(state, item, { ...base, resourceBookings: 'FIXED' })) {
      reasons.push({ code: 'RESOURCE_CAPACITY', certainty: 'HEURISTIC', message: `Every feasible time for "${item.id}" is taken by other placed items on its resources`, resourceIds: item.eligible });
    }
    const booked = item.participants.filter((participant) => state.ofParticipant(participant).some((booking) => booking.itemId !== item.id));
    if (this.anyStart(state, item, { ...base, rest: false })) {
      reasons.push({ code: 'MINIMUM_REST_CONFLICT', certainty: 'HEURISTIC', message: `The minimum rest of "${item.id}"'s participants leaves no feasible time in the plan found`, participantIds: booked });
    } else if (this.anyStart(state, item, { ...base, participantBookings: 'FIXED' })) {
      const blocking = booked.filter((participant) => this.anyStart(state, item, { ...base, ignoreParticipant: participant }));
      reasons.push({ code: 'PARTICIPANT_CONFLICT', certainty: 'HEURISTIC', message: `"${item.id}"'s participants are booked at every feasible time in the plan found`, participantIds: blocking.length > 0 ? blocking : booked });
    }
    if (this.input.changeoverMs > 0 && this.anyStart(state, item, { ...base, changeover: false })) {
      reasons.push({ code: 'CHANGEOVER_CONFLICT', certainty: 'HEURISTIC', message: `The resource changeover leaves "${item.id}" no feasible time in the plan found`, resourceIds: item.eligible });
    }
    if (fixedRelated.length > 0 && this.anyStart(state, item, { ...base, dependencies: 'FIXED' })) {
      reasons.push({ code: 'DEPENDENCY_WINDOW', certainty: 'HEURISTIC', message: `"${item.id}"'s placed predecessors or successors leave it no feasible time`, relatedItemIds: fixedRelated });
    }
    if (reasons.filter((reason) => reason.code !== 'VALIDATION_REJECTED').length === 0) {
      reasons.push({ code: 'SEARCH_EXHAUSTED', certainty: 'HEURISTIC', message: `The search found no feasible time for "${item.id}"; several constraints combine to block it, and a different plan might still make room` });
    }
    return reasons;
  }
}

function capacity(input: PreparedInput, placeable: readonly string[], fixed: readonly PreparedItem[]) {
  const unproven = { demandMinutes: 0, supplyMinutes: 0, insufficient: false };
  // Overlapping windows would count shared time twice; the bound is then not claimed.
  if (input.windows.some((window, index) => index > 0 && window.start < input.windows[index - 1]!.end)) return unproven;
  let supply = 0;
  const segmentsByResource = new Map<string, { start: number; end: number }[]>();
  for (const resourceId of input.resourceIds) {
    const resource = input.resources.get(resourceId)!;
    if (!resource.available) continue;
    // A shared (non-exclusive) resource has no capacity limit, so nothing is proven.
    if (!resource.exclusive) return unproven;
    const segments = freeSegments(input, resource.unavailable);
    segmentsByResource.set(resourceId, segments);
    for (const segment of segments) supply += segment.end - segment.start + input.changeoverMs;
  }
  // A free segment of length L holding k new items of durations d_i plus fixed bookings
  // overlapping it by f_j needs Σ(d_i + c) + Σ f_j ≤ L + c: every new item but the last
  // in the segment is followed by at least the changeover. Summed over all segments,
  // demand above supply proves that no schedule places every item.
  let demand = 0;
  for (const id of placeable) demand += input.byId.get(id)!.durationMs + input.changeoverMs;
  for (const item of fixed) {
    if (item.current === null) continue;
    for (const segment of segmentsByResource.get(item.current.resourceId) ?? []) {
      demand += Math.max(0, Math.min(segment.end, item.current.end) - Math.max(segment.start, item.current.start));
    }
  }
  return { demandMinutes: msToMinutes(demand), supplyMinutes: msToMinutes(supply), insufficient: demand > supply };
}

/** The planning windows minus a resource's unavailable times. */
function freeSegments(input: PreparedInput, closures: readonly { readonly start: number; readonly end: number }[]): { start: number; end: number }[] {
  const segments: { start: number; end: number }[] = [];
  for (const window of input.windows) {
    let cursor = window.start;
    for (const closure of closures) {
      if (closure.end <= cursor || closure.start >= window.end) continue;
      if (closure.start > cursor) segments.push({ start: cursor, end: closure.start });
      cursor = Math.max(cursor, closure.end);
    }
    if (cursor < window.end) segments.push({ start: cursor, end: window.end });
  }
  return segments;
}

const EMPTY_METRICS: QualityMetrics = {
  placeableItems: 0,
  placedItems: 0,
  unscheduledItems: 0,
  fixedItems: 0,
  lastEnd: null,
  makespanMinutes: 0,
  resourceIdleMinutes: 0,
  participantWaitMinutes: 0,
  utilizationImbalanceMinutes: 0,
  latenessMinutes: 0,
  changedAssignments: 0,
  displacementMinutes: 0,
  resourceChanges: 0,
  softCost: 0,
};

const NO_MOVES = { RELOCATE: 0, SWAP: 0, CHAIN_SHIFT: 0, RUIN_RECREATE: 0 };

/**
 * Generates a schedule for `input`. Pure and deterministic: the same input (in any
 * order), options and solver version give the same result, on any machine and in any
 * timezone. Never throws on bad input; it reports it (`status: INVALID_INPUT`).
 */
export function generateSchedule(input: SolverInput, options: SolverOptions = {}): SolverResult {
  const issues: SolverInputIssue[] = [];
  const resolved = resolveOptions(options, issues);
  const prepared = prepareInput(input, resolved, issues);
  const header = { solver: { name: SOLVER_NAME, version: SOLVER_VERSION }, seed: resolved.seed, options: resolved, inputFingerprint: prepared.fingerprint, optimality: 'NOT_PROVEN' as const };

  if (issues.length > 0) {
    return {
      ...header,
      status: 'INVALID_INPUT',
      valid: false,
      assignments: [],
      unscheduled: [],
      violations: [],
      warnings: [],
      participantCoverage: 'COMPLETE',
      unresolvedItemIds: [],
      baselineViolations: [],
      inputIssues: [...issues].sort((left, right) => compareText(left.code, right.code) || compareText(left.itemIds.join(','), right.itemIds.join(',')) || compareText(left.value ?? '', right.value ?? '')),
      quality: { greedy: EMPTY_METRICS, final: EMPTY_METRICS, softCostImprovement: 0, placedImprovement: 0 },
      diagnostics: { capacity: { demandMinutes: 0, supplyMinutes: 0, insufficient: false } },
      statistics: { candidateEvaluations: 0, constructionEvaluations: 0, objectiveEvaluations: 0, iterations: 0, acceptedMoves: 0, improvingMoves: 0, movesTried: { ...NO_MOVES }, provisionalFallbacks: 0, validationRuns: 0, rejectedByValidation: 0, stopReason: 'INVALID_INPUT' },
    };
  }

  const solver = new Solver(prepared, resolved);
  const greedy = solver.construct();
  const greedyMetrics = solver.metrics(greedy);
  const statistics = { iterations: 0, accepted: 0, improving: 0, moves: { ...NO_MOVES }, stop: 'ITERATION_BUDGET' as SolverStatistics['stopReason'] };
  const final = solver.search(greedy, statistics).clone();

  // The validator has the last word. Placements it refuses are withdrawn (with their
  // dependants), then the plan is checked again; this never happens for a correct solver.
  const rejected = new Set<string>();
  let validation = solver.validate(final);
  let validationRuns = 1;
  for (;;) {
    const offenders = new Set(solver.solverRuleBreaches(final));
    for (const violation of validation.violations) {
      for (const id of violation.itemIds) if (final.bookings.get(id)?.fixed === false) offenders.add(id);
    }
    if (offenders.size === 0) break;
    for (const id of [...offenders].sort(compareText)) {
      final.remove(id);
      rejected.add(id);
    }
    solver.repair(final);
    validation = solver.validate(final);
    validationRuns += 1;
  }

  const finalMetrics = solver.metrics(final);
  const unscheduled: UnscheduledItem[] = [];
  for (const item of prepared.items) {
    if (final.bookings.has(item.id)) continue;
    const reasons = solver.staticReasons.get(item.id) ?? solver.explain(final, item, rejected.has(item.id));
    unscheduled.push({ itemId: item.id, reasons });
  }

  const assignments: SolverAssignment[] = [...final.bookings.values()]
    .sort((left, right) => left.start - right.start || compareText(left.resourceId, right.resourceId) || compareText(left.itemId, right.itemId))
    .map((booking) => {
      const current = prepared.byId.get(booking.itemId)!.current;
      return {
        itemId: booking.itemId,
        resourceId: booking.resourceId,
        start: formatInstant(booking.start),
        end: formatInstant(booking.end),
        durationMinutes: msToMinutes(booking.end - booking.start),
        source: booking.fixed ? 'FIXED' : 'PLACED',
        changed: current === null || current.resourceId !== booking.resourceId || current.start !== booking.start || current.end !== booking.end,
      };
    });

  const baseline = validateSchedule({ ...prepared.validation, items: prepared.validation.items });
  const fixedItems = prepared.items.filter((item) => item.fixed);
  const blocked = unscheduled.filter((entry) => !entry.reasons.every((reason) => reason.code === 'LOCKED_UNASSIGNED'));
  return {
    ...header,
    status: blocked.length === 0 ? 'COMPLETE' : 'PARTIAL',
    valid: validation.valid,
    assignments,
    unscheduled,
    violations: validation.violations,
    warnings: validation.warnings,
    participantCoverage: validation.participantCoverage,
    unresolvedItemIds: validation.unresolvedItemIds,
    baselineViolations: baseline.violations,
    inputIssues: [],
    quality: {
      greedy: greedyMetrics,
      final: finalMetrics,
      softCostImprovement: finalMetrics.unscheduledItems === greedyMetrics.unscheduledItems ? greedyMetrics.softCost - finalMetrics.softCost : 0,
      placedImprovement: finalMetrics.placedItems - greedyMetrics.placedItems,
    },
    diagnostics: { capacity: capacity(prepared, solver.placeable, fixedItems) },
    statistics: {
      candidateEvaluations: solver.evaluations,
      constructionEvaluations: solver.constructionEvaluations,
      objectiveEvaluations: solver.objectiveEvaluations,
      iterations: statistics.iterations,
      acceptedMoves: statistics.accepted,
      improvingMoves: statistics.improving,
      movesTried: statistics.moves,
      provisionalFallbacks: solver.provisionalFallbacks,
      validationRuns,
      rejectedByValidation: rejected.size,
      stopReason: statistics.stop,
    },
  };
}
