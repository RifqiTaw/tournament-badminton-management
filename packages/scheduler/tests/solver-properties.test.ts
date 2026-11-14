import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { formatInstant, generateSchedule, parseInstant, type SolverInput, type SolverItem, type SolverResult } from '../src/index.js';
import { SeededRandom } from '../src/random.js';

const BASE = Date.parse('2026-11-04T00:00:00.000Z');
const iso = (minutes: number) => new Date(BASE + minutes * 60_000).toISOString();

const arbitraryInput = fc
  .record({
    items: fc.array(
      fc.record({
        duration: fc.integer({ min: 10, max: 90 }),
        participants: fc.uniqueArray(fc.integer({ min: 0, max: 7 }), { maxLength: 3 }),
        unresolved: fc.boolean(),
        eligible: fc.option(fc.uniqueArray(fc.integer({ min: 0, max: 3 }), { minLength: 1, maxLength: 3 }), { nil: null }),
        lockedAt: fc.option(fc.record({ resource: fc.integer({ min: 0, max: 2 }), start: fc.integer({ min: 0, max: 600 }) }), { freq: 5, nil: null }),
        priority: fc.integer({ min: 0, max: 2 }),
      }),
      { minLength: 1, maxLength: 14 },
    ),
    resources: fc.integer({ min: 1, max: 3 }),
    closures: fc.array(fc.record({ resource: fc.integer({ min: 0, max: 2 }), start: fc.integer({ min: 0, max: 600 }), length: fc.integer({ min: 10, max: 120 }) }), { maxLength: 3 }),
    windows: fc.uniqueArray(fc.integer({ min: 0, max: 3 }), { minLength: 1, maxLength: 3 }),
    edges: fc.array(fc.tuple(fc.nat(), fc.nat(), fc.boolean()), { maxLength: 6 }),
    rest: fc.integer({ min: 0, max: 30 }),
    changeover: fc.integer({ min: 0, max: 15 }),
  })
  .map((raw): SolverInput => {
    const items: SolverItem[] = raw.items.map((entry, index) => ({
      id: `item-${index}`,
      durationMinutes: entry.duration,
      participantIds: entry.participants.map((participant) => `p${participant}`),
      hasUnresolvedParticipants: entry.unresolved,
      ...(entry.eligible === null ? {} : { eligibleResourceIds: entry.eligible.map((resource) => `r${resource}`) }),
      ...(entry.lockedAt === null ? {} : { locked: true, assignment: { resourceId: `r${entry.lockedAt.resource}`, start: iso(entry.lockedAt.start) } }),
      priority: entry.priority,
    }));
    // Edges only go forward, so the dependencies form a DAG.
    const dependencies = raw.edges
      .map(([a, b, carries]) => [a % items.length, b % items.length, carries] as const)
      .filter(([a, b]) => a < b)
      .map(([a, b, carries]) => ({ predecessorId: `item-${a}`, successorId: `item-${b}`, carriesParticipants: carries }));
    return {
      items,
      resources: Array.from({ length: raw.resources }, (_, index) => ({
        id: `r${index}`,
        unavailableIntervals: raw.closures.filter((closure) => closure.resource === index).map((closure) => ({ start: iso(closure.start), end: iso(closure.start + closure.length) })),
      })),
      dependencies,
      constraints: {
        minimumRestMinutes: raw.rest,
        resourceChangeoverMinutes: raw.changeover,
        // Sessions of 2½ hours, each starting on the hour of a 3-hour slot.
        planningWindows: raw.windows.map((slot) => ({ start: iso(slot * 180), end: iso(slot * 180 + 150) })),
      },
    };
  });

const FAST = { budget: { maxIterations: 60 } } as const;

/** Every hard constraint, checked by brute force over all pairs, independent of the solver. */
function hardConstraintBreaches(input: SolverInput, result: SolverResult): string[] {
  const breaches: string[] = [];
  const rest = (input.constraints?.minimumRestMinutes ?? 0) * 60_000;
  const changeover = (input.constraints?.resourceChangeoverMinutes ?? 0) * 60_000;
  const windows = (input.constraints?.planningWindows ?? []).map((window) => [parseInstant(window.start)!, parseInstant(window.end)!] as const);
  const byId = new Map(input.items.map((item) => [item.id, item]));
  const booked = new Map(result.assignments.map((entry) => [entry.itemId, { ...entry, s: parseInstant(entry.start)!, e: parseInstant(entry.end)! }]));

  for (const item of input.items) {
    const booking = booked.get(item.id);
    if (item.locked === true && item.assignment != null) {
      if (booking === undefined || booking.resourceId !== item.assignment.resourceId || booking.s !== parseInstant(item.assignment.start)) breaches.push(`locked ${item.id} moved`);
      continue;
    }
    if (booking === undefined) continue;
    if (booking.e - booking.s !== item.durationMinutes * 60_000) breaches.push(`${item.id} wrong duration`);
    if (item.eligibleResourceIds !== undefined && !item.eligibleResourceIds.includes(booking.resourceId)) breaches.push(`${item.id} ineligible`);
    if (!windows.some(([start, end]) => start <= booking.s && booking.e <= end)) breaches.push(`${item.id} outside windows`);
    const resource = input.resources.find((entry) => entry.id === booking.resourceId)!;
    for (const closure of resource.unavailableIntervals ?? []) {
      if (booking.s < parseInstant(closure.end)! && parseInstant(closure.start)! < booking.e) breaches.push(`${item.id} in closure`);
    }
  }
  const entries = [...booked.values()];
  for (let i = 0; i < entries.length; i += 1) {
    for (let j = i + 1; j < entries.length; j += 1) {
      const a = entries[i]!;
      const b = entries[j]!;
      if (a.source === 'FIXED' && b.source === 'FIXED') continue;
      const gap = Math.max(b.s - a.e, a.s - b.e);
      if (a.resourceId === b.resourceId && gap < changeover) breaches.push(`${a.itemId}/${b.itemId} resource`);
      const shared = (byId.get(a.itemId)!.participantIds ?? []).some((participant) => (byId.get(b.itemId)!.participantIds ?? []).includes(participant));
      if (shared && gap < rest) breaches.push(`${a.itemId}/${b.itemId} participant`);
    }
  }
  for (const dependency of input.dependencies ?? []) {
    const predecessor = booked.get(dependency.predecessorId);
    const successor = booked.get(dependency.successorId);
    if (successor === undefined || successor.source === 'FIXED') continue;
    if (predecessor === undefined) breaches.push(`${dependency.successorId} before unscheduled predecessor`);
    else if (successor.s < predecessor.e + (dependency.carriesParticipants === true ? rest : 0)) breaches.push(`${dependency.successorId} too early`);
  }
  return breaches;
}

describe('generateSchedule — properties', () => {
  it('never breaks a hard constraint, never moves a locked item, and the validator agrees', () => {
    fc.assert(
      fc.property(arbitraryInput, fc.integer({ min: 0, max: 1000 }), (input, seed) => {
        const result = generateSchedule(input, { ...FAST, seed });
        expect(result.status).not.toBe('INVALID_INPUT');
        expect(result.valid).toBe(true);
        expect(result.statistics.rejectedByValidation).toBe(0);
        expect(hardConstraintBreaches(input, result)).toEqual([]);
        // Every placeable item is either placed or explained.
        for (const entry of result.unscheduled) expect(entry.reasons.length).toBeGreaterThan(0);
        expect(result.assignments.length + result.unscheduled.length).toBe(input.items.length);
      }),
      { numRuns: 120 },
    );
  });

  it('is never worse than its own greedy construction', () => {
    fc.assert(
      fc.property(arbitraryInput, (input) => {
        const { quality } = generateSchedule(input, FAST);
        expect(quality.final.placedItems).toBeGreaterThanOrEqual(quality.greedy.placedItems);
        if (quality.final.placedItems === quality.greedy.placedItems) expect(quality.final.softCost).toBeLessThanOrEqual(quality.greedy.softCost + 1e-9);
      }),
      { numRuns: 80 },
    );
  });

  it('gives the same result whatever order the input is listed in', () => {
    fc.assert(
      fc.property(arbitraryInput, fc.integer(), (input, shuffleSeed) => {
        const random = new SeededRandom(shuffleSeed);
        const shuffled: SolverInput = {
          ...input,
          items: random.shuffle(input.items).map((item) => ({ ...item, participantIds: random.shuffle(item.participantIds ?? []) })),
          resources: random.shuffle(input.resources),
          dependencies: random.shuffle(input.dependencies ?? []),
        };
        expect(generateSchedule(shuffled, FAST)).toEqual(generateSchedule(input, FAST));
      }),
      { numRuns: 60 },
    );
  });

  it('formats instants exactly like Date#toISOString, without Date', () => {
    fc.assert(
      fc.property(fc.integer({ min: -62_135_596_800_000, max: 253_402_300_799_999 }), (ms) => {
        expect(formatInstant(ms)).toBe(new Date(ms).toISOString());
        expect(parseInstant(formatInstant(ms))).toBe(ms);
      }),
      { numRuns: 2000 },
    );
  });
});
