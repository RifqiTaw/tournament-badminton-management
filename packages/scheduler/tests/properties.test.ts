import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { validateSchedule, validateScheduleChange, type ScheduledItem } from '../src/index.js';

const BASE = Date.parse('2026-11-04T00:00:00.000Z');
const iso = (minutes: number) => new Date(BASE + minutes * 60_000).toISOString();

interface Raw {
  readonly resource: number | null;
  readonly start: number;
  readonly length: number;
  readonly participants: readonly number[];
}

const rawItem = fc.record({
  resource: fc.option(fc.integer({ min: 0, max: 2 }), { nil: null }),
  start: fc.integer({ min: 0, max: 240 }),
  length: fc.integer({ min: 1, max: 60 }),
  participants: fc.uniqueArray(fc.integer({ min: 0, max: 5 }), { maxLength: 3 }),
});

const schedule = fc.record({
  items: fc.array(rawItem, { maxLength: 12 }),
  rest: fc.integer({ min: 0, max: 30 }),
  changeover: fc.integer({ min: 0, max: 15 }),
});

function toItems(raw: readonly Raw[]): ScheduledItem[] {
  return raw.map((entry, index) => ({
    id: `item-${index}`,
    resourceId: entry.resource === null ? null : `court-${entry.resource}`,
    interval: { start: iso(entry.start), end: iso(entry.start + entry.length) },
    participantIds: entry.participants.map((participant) => `p${participant}`),
  }));
}

const RESOURCES = [{ id: 'court-0' }, { id: 'court-1' }, { id: 'court-2' }];

/** The brute-force answer: every conflicting pair, checked the obvious way. */
function oracle(raw: readonly Raw[], rest: number, changeover = 0) {
  const resourcePairs: string[] = [];
  const participantPairs: string[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    for (let j = i + 1; j < raw.length; j += 1) {
      const a = raw[i]!;
      const b = raw[j]!;
      const overlap = a.start < b.start + b.length && b.start < a.start + a.length;
      const gap = Math.max(b.start - (a.start + a.length), a.start - (b.start + b.length));
      const key = [`item-${i}`, `item-${j}`].sort().join('|');
      if ((overlap || gap < changeover) && a.resource !== null && a.resource === b.resource) resourcePairs.push(key);
      if (a.participants.some((participant) => b.participants.includes(participant)) && (overlap || gap < rest)) participantPairs.push(key);
    }
  }
  return { resourcePairs: resourcePairs.sort(), participantPairs: participantPairs.sort() };
}

function shuffled<T>(values: readonly T[], seed: number): T[] {
  const copy = [...values];
  let state = seed;
  for (let index = copy.length - 1; index > 0; index -= 1) {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    const other = state % (index + 1);
    [copy[index], copy[other]] = [copy[other]!, copy[index]!];
  }
  return copy;
}

describe('scheduler properties', () => {
  it('finds exactly the resource and participant conflicts a brute-force check finds', () => {
    fc.assert(fc.property(schedule, ({ items, rest, changeover }) => {
      const result = validateSchedule({ items: toItems(items), resources: RESOURCES, constraints: { minimumRestMinutes: rest, resourceChangeoverMinutes: changeover } });
      const expected = oracle(items, rest, changeover);
      const pairsOf = (...codes: string[]) => result.violations.filter((violation) => codes.includes(violation.code)).map((violation) => violation.itemIds.join('|')).sort();
      expect(pairsOf('RESOURCE_OVERLAP', 'RESOURCE_CHANGEOVER')).toEqual(expected.resourcePairs);
      expect(pairsOf('PARTICIPANT_OVERLAP', 'PARTICIPANT_REST')).toEqual(expected.participantPairs);
      expect(result.valid).toBe(expected.resourcePairs.length === 0 && expected.participantPairs.length === 0);
    }));
  });

  it('gives the same result whatever the input order', () => {
    fc.assert(fc.property(schedule, fc.integer({ min: 1, max: 1_000_000 }), ({ items, rest }, seed) => {
      const base = toItems(items);
      const dependencies = base.slice(1).map((item, index) => ({ predecessorId: base[index]!.id, successorId: item.id, carriesParticipants: index % 2 === 0 }));
      const ordered = validateSchedule({ items: base, resources: RESOURCES, dependencies, constraints: { minimumRestMinutes: rest } });
      const reordered = validateSchedule({ items: shuffled(base, seed), resources: shuffled(RESOURCES, seed + 1), dependencies: shuffled(dependencies, seed + 2), constraints: { minimumRestMinutes: rest } });
      expect(reordered).toEqual(ordered);
    }));
  });

  it('reports nothing for a proposal identical to its baseline', () => {
    fc.assert(fc.property(schedule, ({ items, rest }) => {
      const current = toItems(items);
      expect(validateScheduleChange({ baseline: current, items: current, resources: RESOURCES, constraints: { minimumRestMinutes: rest } }).violations).toEqual([]);
    }));
  });

  it('never reports a valid change as conflicting with itself only: every violation names a changed item', () => {
    fc.assert(fc.property(schedule, fc.nat(), ({ items, rest }, pick) => {
      const current = toItems(items);
      if (current.length === 0) return;
      const index = pick % current.length;
      const proposal = current.map((item, position) => position === index ? { ...item, interval: { start: iso(300), end: iso(330) } } : item);
      const result = validateScheduleChange({ baseline: current, items: proposal, resources: RESOURCES, constraints: { minimumRestMinutes: rest } });
      for (const violation of result.violations) expect(violation.itemIds).toContain(`item-${index}`);
    }));
  });
});
