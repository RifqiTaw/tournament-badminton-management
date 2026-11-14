import { msToMinutes } from './instant.js';
import { compareText, violation, type NormalizedInput, type NormalizedItem } from './model.js';
import type { ScheduleViolation } from './types.js';

/** Half-open intervals: `[a, b)` and `[b, c)` do not overlap. */
export function overlaps(left: NormalizedItem, right: NormalizedItem): boolean {
  return left.start < right.end && right.start < left.end;
}

/** The time between two non-overlapping intervals, whichever comes first. */
function gapBetween(left: NormalizedItem, right: NormalizedItem): number {
  return Math.max(right.start - left.end, left.start - right.end);
}

function scheduled(input: NormalizedInput): NormalizedItem[] {
  return [...input.items.values()]
    .filter((item) => item.intervalState === 'VALID')
    .sort((left, right) => left.start - right.start || compareText(left.id, right.id));
}

function pairKey(left: string, right: string): string {
  return left < right ? `${left}\u0000${right}` : `${right}\u0000${left}`;
}

/** Items must name a resource that exists and is available. */
export function checkResourceValidity(input: NormalizedInput): ScheduleViolation[] {
  const found: ScheduleViolation[] = [];
  for (const item of input.items.values()) {
    if (item.resourceId === null) continue;
    const resource = input.resources.get(item.resourceId);
    if (resource === undefined) {
      found.push(violation('UNKNOWN_RESOURCE', `Item "${item.id}" is assigned to unknown resource "${item.resourceId}"`, { itemIds: [item.id], resourceId: item.resourceId }));
    } else if (!resource.available) {
      found.push(violation('RESOURCE_UNAVAILABLE', `Item "${item.id}" is assigned to unavailable resource "${item.resourceId}"`, { itemIds: [item.id], resourceId: item.resourceId }));
    }
  }
  return found;
}

/** No item during a time its resource cannot be used. */
export function checkResourceWindows(input: NormalizedInput): ScheduleViolation[] {
  const found: ScheduleViolation[] = [];
  for (const item of scheduled(input)) {
    if (item.resourceId === null) continue;
    for (const window of input.resources.get(item.resourceId)?.unavailable ?? []) {
      if (item.start < window.end && window.start < item.end) {
        found.push(violation('RESOURCE_UNAVAILABLE_WINDOW', `Item "${item.id}" overlaps an unavailable time of resource "${item.resourceId}"`, { itemIds: [item.id], resourceId: item.resourceId, value: window.label }));
      }
    }
  }
  return found;
}

/** With planning windows, every scheduled item lies entirely inside one of them. */
export function checkPlanningWindows(input: NormalizedInput): ScheduleViolation[] {
  const windows = input.planningWindows;
  if (windows === null) return [];
  return scheduled(input)
    .filter((item) => !windows.some((window) => window.start <= item.start && item.end <= window.end))
    .map((item) => violation('OUTSIDE_PLANNING_WINDOW', `Item "${item.id}" is not inside any planning window`, { itemIds: [item.id] }));
}

/**
 * No two items on one exclusive resource at the same time, and at least the changeover
 * between two items on it.
 */
export function checkResourceOverlap(input: NormalizedInput): ScheduleViolation[] {
  const byResource = new Map<string, NormalizedItem[]>();
  for (const item of scheduled(input)) {
    if (item.resourceId === null || input.resources.get(item.resourceId)?.exclusive !== true) continue;
    const list = byResource.get(item.resourceId);
    if (list === undefined) byResource.set(item.resourceId, [item]);
    else list.push(item);
  }
  const found: ScheduleViolation[] = [];
  for (const [resourceId, items] of byResource) {
    // A sweep over start-sorted items: everything still active (its end plus the
    // changeover not yet reached) conflicts with the newcomer.
    let active: NormalizedItem[] = [];
    for (const item of items) {
      active = active.filter((other) => other.end + input.changeoverMs > item.start);
      for (const other of active) {
        if (overlaps(other, item)) {
          found.push(violation('RESOURCE_OVERLAP', `Items "${other.id}" and "${item.id}" overlap on resource "${resourceId}"`, { itemIds: [other.id, item.id], resourceId }));
        } else {
          found.push(violation('RESOURCE_CHANGEOVER', `Items "${other.id}" and "${item.id}" leave resource "${resourceId}" less than the changeover`, {
            itemIds: [other.id, item.id],
            resourceId,
            requiredGapMinutes: msToMinutes(input.changeoverMs),
            actualGapMinutes: msToMinutes(gapBetween(other, item)),
          }));
        }
      }
      active.push(item);
    }
  }
  return found;
}

function itemsByParticipant(items: readonly NormalizedItem[]): Map<string, NormalizedItem[]> {
  const byParticipant = new Map<string, NormalizedItem[]>();
  for (const item of items) {
    for (const participantId of item.participantIds) {
      const list = byParticipant.get(participantId);
      if (list === undefined) byParticipant.set(participantId, [item]);
      else list.push(item);
    }
  }
  return byParticipant;
}

/**
 * No participant in two overlapping items, and at least the minimum rest between two
 * of their items. Reported once per pair of items, naming every shared participant.
 */
export function checkParticipants(input: NormalizedInput): ScheduleViolation[] {
  const pairs = new Map<string, { left: NormalizedItem; right: NormalizedItem; participants: Set<string> }>();
  for (const [participantId, items] of itemsByParticipant(scheduled(input))) {
    for (let i = 0; i < items.length; i += 1) {
      const left = items[i]!;
      for (let j = i + 1; j < items.length; j += 1) {
        const right = items[j]!;
        // Start-sorted: once one is far enough after `left`, so is every later one.
        if (right.start >= left.end + input.restMs) break;
        const key = pairKey(left.id, right.id);
        const pair = pairs.get(key) ?? { left, right, participants: new Set<string>() };
        pair.participants.add(participantId);
        pairs.set(key, pair);
      }
    }
  }
  const found: ScheduleViolation[] = [];
  for (const { left, right, participants } of pairs.values()) {
    const participantIds = [...participants];
    if (overlaps(left, right)) {
      found.push(violation('PARTICIPANT_OVERLAP', `Items "${left.id}" and "${right.id}" overlap and share participant(s) ${participantIds.sort(compareText).join(', ')}`, { itemIds: [left.id, right.id], participantIds }));
    } else {
      const gap = gapBetween(left, right);
      found.push(violation('PARTICIPANT_REST', `Items "${left.id}" and "${right.id}" leave shared participant(s) less than the minimum rest`, {
        itemIds: [left.id, right.id],
        participantIds,
        requiredGapMinutes: msToMinutes(input.restMs),
        actualGapMinutes: msToMinutes(gap),
      }));
    }
  }
  return found;
}

/**
 * A successor may not start before its predecessor's planned end plus the gap. A
 * scheduled successor whose predecessor has no time cannot be shown to be in order,
 * so that is a violation too; an unscheduled successor constrains nothing yet.
 */
export function checkDependencies(input: NormalizedInput): ScheduleViolation[] {
  const found: ScheduleViolation[] = [];
  for (const dependency of input.dependencies) {
    const predecessor = input.items.get(dependency.predecessorId);
    const successor = input.items.get(dependency.successorId);
    if (predecessor === undefined || successor === undefined || successor.intervalState !== 'VALID') continue;
    const fields = { itemIds: [predecessor.id, successor.id], predecessorId: predecessor.id, successorId: successor.id };
    if (predecessor.intervalState === 'NONE') {
      found.push(violation('DEPENDENCY_NOT_SCHEDULED', `Item "${successor.id}" is scheduled but its predecessor "${predecessor.id}" is not`, fields));
    } else if (predecessor.intervalState === 'VALID') {
      const actual = successor.start - predecessor.end;
      if (actual < dependency.gapMs) {
        found.push(violation('DEPENDENCY_ORDER', `Item "${successor.id}" starts before predecessor "${predecessor.id}" ends (plus the required gap)`, {
          ...fields,
          requiredGapMinutes: msToMinutes(dependency.gapMs),
          actualGapMinutes: msToMinutes(actual),
        }));
      }
    }
  }
  return found;
}

/**
 * Items whose participants are dependency cycles cannot be ordered at all. Peeling off
 * items with no remaining predecessors, then items with no remaining successors, leaves
 * exactly the items on or between cycles — in linear time, with no recursion.
 */
export function checkCycles(input: NormalizedInput): ScheduleViolation[] {
  const incoming = new Map<string, Set<string>>();
  const outgoing = new Map<string, Set<string>>();
  for (const { predecessorId, successorId } of input.dependencies) {
    if (!outgoing.has(predecessorId)) outgoing.set(predecessorId, new Set());
    if (!incoming.has(successorId)) incoming.set(successorId, new Set());
    outgoing.get(predecessorId)!.add(successorId);
    incoming.get(successorId)!.add(predecessorId);
  }
  const remaining = new Set<string>([...incoming.keys(), ...outgoing.keys()]);
  const peel = (from: Map<string, Set<string>>, to: Map<string, Set<string>>) => {
    const queue = [...remaining].filter((id) => (from.get(id)?.size ?? 0) === 0);
    while (queue.length > 0) {
      const id = queue.pop()!;
      if (!remaining.delete(id)) continue;
      for (const next of to.get(id) ?? []) {
        const links = from.get(next);
        links?.delete(id);
        if (remaining.has(next) && (links?.size ?? 0) === 0) queue.push(next);
      }
    }
  };
  // Work on copies: the sets are emptied as items are peeled.
  const copy = (map: Map<string, Set<string>>) => new Map([...map].map(([id, set]) => [id, new Set(set)]));
  peel(copy(incoming), outgoing);
  peel(copy(outgoing), incoming);
  if (remaining.size === 0) return [];
  return [violation('DEPENDENCY_CYCLE', `Dependencies among ${remaining.size} items form a cycle`, { itemIds: [...remaining] })];
}

function reach(from: string, links: ReadonlyMap<string, readonly string[]>): Set<string> {
  const seen = new Set<string>();
  const queue = [from];
  while (queue.length > 0) {
    for (const next of links.get(queue.pop()!) ?? []) {
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return seen;
}

/**
 * Advisories for items whose participants are not all known. Whoever comes through a
 * participant-carrying predecessor may take part, so if one of those candidates is
 * also booked elsewhere at an overlapping or too-close time, that is a conflict that
 * may or may not happen. Ancestors and descendants are excluded: their order is a
 * dependency question, checked above.
 */
export function checkPotentialConflicts(input: NormalizedInput): ScheduleViolation[] {
  const predecessors = new Map<string, string[]>();
  const carryingPredecessors = new Map<string, string[]>();
  const successors = new Map<string, string[]>();
  const add = (map: Map<string, string[]>, key: string, value: string) => {
    const list = map.get(key);
    if (list === undefined) map.set(key, [value]);
    else list.push(value);
  };
  for (const dependency of input.dependencies) {
    add(predecessors, dependency.successorId, dependency.predecessorId);
    add(successors, dependency.predecessorId, dependency.successorId);
    if (dependency.carriesParticipants) add(carryingPredecessors, dependency.successorId, dependency.predecessorId);
  }
  const byParticipant = itemsByParticipant(scheduled(input));
  const pairs = new Map<string, { item: NormalizedItem; other: NormalizedItem; participants: Set<string> }>();

  for (const item of scheduled(input)) {
    if (!item.unresolved) continue;
    // Candidates come from carrying predecessors; an unresolved one passes on its own.
    const candidates = new Set<string>();
    const visited = new Set<string>();
    const queue = [...(carryingPredecessors.get(item.id) ?? [])];
    while (queue.length > 0) {
      const id = queue.pop()!;
      if (visited.has(id)) continue;
      visited.add(id);
      const predecessor = input.items.get(id);
      if (predecessor === undefined) continue;
      for (const participantId of predecessor.participantIds) candidates.add(participantId);
      if (predecessor.unresolved) queue.push(...(carryingPredecessors.get(id) ?? []));
    }
    for (const known of item.participantIds) candidates.delete(known);
    if (candidates.size === 0) continue;

    const related = new Set([item.id, ...reach(item.id, predecessors), ...reach(item.id, successors)]);
    for (const candidate of candidates) {
      for (const other of byParticipant.get(candidate) ?? []) {
        if (related.has(other.id)) continue;
        if (!overlaps(item, other) && gapBetween(item, other) >= input.restMs) continue;
        const key = pairKey(item.id, other.id);
        const pair = pairs.get(key) ?? { item, other, participants: new Set<string>() };
        pair.participants.add(candidate);
        pairs.set(key, pair);
      }
    }
  }
  return [...pairs.values()].map(({ item, other, participants }) => violation(
    'POTENTIAL_PARTICIPANT_CONFLICT',
    `Item "${item.id}" has unresolved participants; ${[...participants].sort(compareText).join(', ')} may advance into it while also booked in "${other.id}"`,
    { itemIds: [item.id, other.id], participantIds: [...participants] },
    'WARNING',
  ));
}
