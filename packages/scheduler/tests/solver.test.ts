import { describe, expect, it } from 'vitest';

import {
  generateSchedule,
  parseInstant,
  validateSchedule,
  type SolverInput,
  type SolverItem,
  type SolverResult,
  type UnscheduledReasonCode,
} from '../src/index.js';
import { SeededRandom } from '../src/random.js';
import { tournamentWorkload } from './workloads.js';

const at = (time: string, day = 4) => `2026-11-0${day}T${time}:00.000Z`;
const morning = { start: at('08:00'), end: at('12:00') };

function placed(result: SolverResult, id: string) {
  const assignment = result.assignments.find((entry) => entry.itemId === id);
  if (assignment === undefined) throw new Error(`"${id}" was not placed`);
  return { ...assignment, startMs: parseInstant(assignment.start)!, endMs: parseInstant(assignment.end)! };
}

function codes(result: SolverResult, id: string): UnscheduledReasonCode[] {
  return result.unscheduled.find((entry) => entry.itemId === id)?.reasons.map((reason) => reason.code) ?? [];
}

/** The whole proposal (fixed and placed) as a plain validator input. */
function revalidate(input: SolverInput, result: SolverResult) {
  return validateSchedule({
    items: input.items.map((item) => {
      const assignment = result.assignments.find((entry) => entry.itemId === item.id);
      return {
        id: item.id,
        participantIds: item.participantIds ?? [],
        hasUnresolvedParticipants: item.hasUnresolvedParticipants ?? false,
        resourceId: assignment?.resourceId ?? null,
        interval: assignment === undefined ? null : { start: assignment.start, end: assignment.end },
      };
    }),
    resources: input.resources,
    dependencies: input.dependencies ?? [],
    constraints: input.constraints ?? {},
  });
}

const simple = (count: number, extra: Partial<SolverItem> = {}): SolverItem[] =>
  Array.from({ length: count }, (_, index) => ({ id: `m${index}`, durationMinutes: 30, participantIds: [`p${index}`, `q${index}`], ...extra }));

describe('generateSchedule — determinism', () => {
  const input = tournamentWorkload({ matches: 40, resources: 3, days: 1, seed: 7 });

  it('gives an identical result for the same input, options and version', () => {
    expect(generateSchedule(input, { seed: 11 })).toEqual(generateSchedule(input, { seed: 11 }));
  });

  it('does not depend on the order of items, resources, dependencies or participants', () => {
    const random = new SeededRandom(99);
    const shuffled: SolverInput = {
      ...input,
      items: random.shuffle(input.items).map((item) => ({ ...item, participantIds: random.shuffle(item.participantIds ?? []) })),
      resources: random.shuffle(input.resources),
      dependencies: random.shuffle(input.dependencies ?? []),
      constraints: { ...input.constraints, planningWindows: random.shuffle(input.constraints?.planningWindows ?? []) },
    };
    expect(generateSchedule(shuffled, { seed: 11 })).toEqual(generateSchedule(input, { seed: 11 }));
  });

  it('reads instants by their offset: the same moments written in another zone plan identically', () => {
    const utc: SolverInput = { items: simple(4), resources: [{ id: 'c1' }], constraints: { planningWindows: [morning] } };
    const jakarta: SolverInput = { ...utc, constraints: { planningWindows: [{ start: '2026-11-04T15:00:00+07:00', end: '2026-11-04T19:00:00+07:00' }] } };
    const left = generateSchedule(utc);
    const right = generateSchedule(jakarta);
    expect(right.inputFingerprint).toBe(left.inputFingerprint);
    expect(right.assignments).toEqual(left.assignments);
    expect(left.assignments[0]!.start).toBe(at('08:00'));
  });

  it('reports the seed, version and a fingerprint that changes with the input', () => {
    const result = generateSchedule(input, { seed: 5 });
    expect(result.seed).toBe(5);
    expect(result.solver).toEqual({ name: 'greedy-local-search', version: '1.1.0' });
    expect(result.optimality).toBe('NOT_PROVEN');
    expect(result.inputFingerprint).toMatch(/^[0-9a-f]{16}$/);
    const changed = generateSchedule({ ...input, items: input.items.map((item, index) => (index === 0 ? { ...item, durationMinutes: 31 } : item)) }, { seed: 5 });
    expect(changed.inputFingerprint).not.toBe(result.inputFingerprint);
  });
});

describe('generateSchedule — hard constraints', () => {
  it('never double-books a resource and keeps the changeover between bookings', () => {
    const result = generateSchedule({ items: simple(6), resources: [{ id: 'c1' }], constraints: { resourceChangeoverMinutes: 10, planningWindows: [morning] } });
    expect(result.status).toBe('COMPLETE');
    const starts = result.assignments.map((entry) => entry.start.slice(11, 16));
    expect(starts).toEqual(['08:00', '08:40', '09:20', '10:00', '10:40', '11:20']);
  });

  it('keeps a participant out of overlapping items and gives them the minimum rest', () => {
    const items: SolverItem[] = [
      { id: 'a', durationMinutes: 30, participantIds: ['shared', 'x'] },
      { id: 'b', durationMinutes: 30, participantIds: ['shared', 'y'] },
    ];
    const result = generateSchedule({ items, resources: [{ id: 'c1' }, { id: 'c2' }], constraints: { minimumRestMinutes: 20, planningWindows: [morning] } });
    const [first, second] = [placed(result, 'a'), placed(result, 'b')].sort((left, right) => left.startMs - right.startMs);
    expect(second!.startMs - first!.endMs).toBeGreaterThanOrEqual(20 * 60_000);
    expect(result.valid).toBe(true);
  });

  it('places items inside one session, never across a break', () => {
    const windows = [{ start: at('08:00'), end: at('09:00') }, { start: at('09:30'), end: at('11:00') }];
    const result = generateSchedule({ items: simple(3, { durationMinutes: 40 }), resources: [{ id: 'c1' }], constraints: { planningWindows: windows } });
    expect(result.assignments.map((entry) => `${entry.start.slice(11, 16)}-${entry.end.slice(11, 16)}`)).toEqual(['08:00-08:40', '09:30-10:10', '10:10-10:50']);
  });

  it('works around a court closure and never books into it', () => {
    const resources = [{ id: 'c1', unavailableIntervals: [{ start: at('08:30'), end: at('10:00') }] }];
    const result = generateSchedule({ items: simple(3), resources, constraints: { planningWindows: [morning] } });
    expect(result.assignments.map((entry) => entry.start.slice(11, 16))).toEqual(['08:00', '10:00', '10:30']);
  });

  it('never uses an unavailable resource or one the item may not use', () => {
    const items: SolverItem[] = [
      { id: 'pinned', durationMinutes: 30, eligibleResourceIds: ['c2'] },
      { id: 'free', durationMinutes: 30 },
    ];
    const result = generateSchedule({ items, resources: [{ id: 'c1', available: false }, { id: 'c2' }, { id: 'c3' }], constraints: { planningWindows: [morning] } });
    expect(placed(result, 'pinned').resourceId).toBe('c2');
    expect(placed(result, 'free').resourceId).not.toBe('c1');
  });

  it('keeps locked bookings exactly as they are, even ones that now break a rule', () => {
    const items: SolverItem[] = [
      // Locked inside a closure added later: kept, reported as a baseline conflict, never moved.
      { id: 'locked', durationMinutes: 30, participantIds: ['p'], locked: true, assignment: { resourceId: 'c1', start: at('09:00') } },
      { id: 'other', durationMinutes: 30, participantIds: ['p'] },
    ];
    const resources = [{ id: 'c1', unavailableIntervals: [{ start: at('09:00'), end: at('09:30') }] }];
    const result = generateSchedule({ items, resources, constraints: { minimumRestMinutes: 15, planningWindows: [morning] } });
    expect(placed(result, 'locked')).toMatchObject({ resourceId: 'c1', start: at('09:00'), end: at('09:30'), source: 'FIXED', changed: false });
    expect(result.baselineViolations.map((violation) => violation.code)).toContain('RESOURCE_UNAVAILABLE_WINDOW');
    const other = placed(result, 'other');
    expect(other.endMs <= parseInstant(at('08:45'))! || other.startMs >= parseInstant(at('09:45'))!).toBe(true);
    expect(result.valid).toBe(true);
  });

  it('leaves a locked item without a booking unassigned (in progress, never placed)', () => {
    const result = generateSchedule({ items: [{ id: 'live', durationMinutes: 30, locked: true }], resources: [{ id: 'c1' }], constraints: { planningWindows: [morning] } });
    expect(codes(result, 'live')).toEqual(['LOCKED_UNASSIGNED']);
    expect(result.status).toBe('COMPLETE');
  });

  it('replans unlocked bookings by default, and keeps them with keepExistingAssignments', () => {
    const items: SolverItem[] = [
      { id: 'late', durationMinutes: 30, assignment: { resourceId: 'c1', start: at('11:00') } },
      { id: 'new', durationMinutes: 30 },
    ];
    const input: SolverInput = { items, resources: [{ id: 'c1' }], constraints: { planningWindows: [morning] } };
    const replanned = generateSchedule(input);
    expect(replanned.assignments.map((entry) => entry.start.slice(11, 16))).toEqual(['08:00', '08:30']);
    const kept = generateSchedule(input, { keepExistingAssignments: true });
    expect(placed(kept, 'late')).toMatchObject({ start: at('11:00'), source: 'FIXED', changed: false });
    expect(placed(kept, 'new').start).toBe(at('08:00'));
  });

  it('respects the horizon and each item’s earliest start', () => {
    const items: SolverItem[] = [{ id: 'a', durationMinutes: 30 }, { id: 'b', durationMinutes: 30, earliestStart: at('10:07') }];
    const result = generateSchedule({ items, resources: [{ id: 'c1' }], constraints: { planningWindows: [morning] }, horizon: { start: at('09:00'), end: at('23:00') } });
    expect(placed(result, 'a').start).toBe(at('09:00'));
    // Starts are aligned to the 5-minute granularity: 10:07 rounds up to 10:10.
    expect(placed(result, 'b').start).toBe(at('10:10'));
  });

  it('can share a non-exclusive resource', () => {
    const result = generateSchedule({ items: simple(3), resources: [{ id: 'hall', exclusive: false }], constraints: { planningWindows: [morning] } });
    expect(result.assignments.every((entry) => entry.start === at('08:00'))).toBe(true);
  });
});

describe('generateSchedule — dependencies and unknown participants', () => {
  const bracket = (extra: Partial<SolverInput> = {}): SolverInput => ({
    items: [
      { id: 'sf1', durationMinutes: 30, participantIds: ['a', 'b'] },
      { id: 'sf2', durationMinutes: 30, participantIds: ['c', 'd'] },
      { id: 'final', durationMinutes: 30, hasUnresolvedParticipants: true },
    ],
    resources: [{ id: 'c1' }, { id: 'c2' }],
    dependencies: [
      { predecessorId: 'sf1', successorId: 'final', carriesParticipants: true },
      { predecessorId: 'sf2', successorId: 'final', carriesParticipants: true },
    ],
    constraints: { minimumRestMinutes: 20, planningWindows: [morning] },
    ...extra,
  });

  it('starts a successor only after its predecessors end, plus the rest when winners carry over', () => {
    const result = generateSchedule(bracket());
    const final = placed(result, 'final');
    for (const id of ['sf1', 'sf2']) expect(final.startMs - placed(result, id).endMs).toBeGreaterThanOrEqual(20 * 60_000);
    expect(result.participantCoverage).toBe('PARTIAL');
    expect(result.unresolvedItemIds).toEqual(['final']);
  });

  it('keeps possible future participants apart by default, and only warns when told to ignore them', () => {
    const input = bracket({
      items: [...bracket().items, { id: 'other-event', durationMinutes: 30, participantIds: ['a', 'z'] }],
      resources: [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }],
    });
    const avoided = generateSchedule(input);
    expect(avoided.warnings).toEqual([]);
    const ignored = generateSchedule(input, { provisionalParticipants: 'IGNORE', budget: { maxIterations: 0 } });
    // With room for everything at once, the final may clash with "a"'s other event — a warning, never an error.
    expect(ignored.valid).toBe(true);
    expect(ignored.warnings.every((warning) => warning.code === 'POTENTIAL_PARTICIPANT_CONFLICT')).toBe(true);
  });

  it('honours a fixed successor by finishing its predecessors in time', () => {
    const input = bracket({
      items: [
        ...bracket().items.filter((item) => item.id !== 'final'),
        { id: 'final', durationMinutes: 30, hasUnresolvedParticipants: true, locked: true, assignment: { resourceId: 'c1', start: at('09:00') } },
      ],
    });
    const result = generateSchedule(input);
    for (const id of ['sf1', 'sf2']) expect(placed(result, id).endMs).toBeLessThanOrEqual(parseInstant(at('08:40'))!);
    expect(result.valid).toBe(true);
  });

  it('leaves cycles unscheduled with a proven reason and plans everything else', () => {
    const input: SolverInput = {
      items: [...simple(2), { id: 'x', durationMinutes: 30 }, { id: 'y', durationMinutes: 30 }],
      resources: [{ id: 'c1' }],
      dependencies: [{ predecessorId: 'x', successorId: 'y' }, { predecessorId: 'y', successorId: 'x' }],
      constraints: { planningWindows: [morning] },
    };
    const result = generateSchedule(input);
    expect(codes(result, 'x')).toEqual(['DEPENDENCY_CYCLE']);
    expect(result.unscheduled.find((entry) => entry.itemId === 'y')?.reasons[0]).toMatchObject({ code: 'DEPENDENCY_CYCLE', certainty: 'PROVEN', relatedItemIds: ['x'] });
    expect(result.assignments.map((entry) => entry.itemId).sort()).toEqual(['m0', 'm1']);
    expect(result.status).toBe('PARTIAL');
  });

  it('does not schedule a successor whose predecessor cannot be scheduled', () => {
    const input = bracket({ items: [...bracket().items.filter((item) => item.id !== 'sf2'), { id: 'sf2', durationMinutes: 0, participantIds: ['c', 'd'] }] });
    const result = generateSchedule(input);
    expect(codes(result, 'sf2')).toEqual(['INVALID_DURATION']);
    expect(result.unscheduled.find((entry) => entry.itemId === 'final')?.reasons).toEqual([
      expect.objectContaining({ code: 'DEPENDENCY_UNSCHEDULED', certainty: 'PROVEN', relatedItemIds: ['sf2'] }),
    ]);
  });
});

describe('generateSchedule — infeasibility and partial schedules', () => {
  it('proves an item has no eligible resource', () => {
    const result = generateSchedule({ items: [{ id: 'a', durationMinutes: 30, eligibleResourceIds: ['gone'] }], resources: [{ id: 'c1' }], constraints: { planningWindows: [morning] } });
    expect(result.unscheduled[0]!.reasons[0]).toMatchObject({ code: 'NO_ELIGIBLE_RESOURCE', certainty: 'PROVEN', resourceIds: ['gone'] });
    expect(result.status).toBe('PARTIAL');
  });

  it('proves an item is longer than every session', () => {
    const result = generateSchedule({ items: [{ id: 'a', durationMinutes: 300 }], resources: [{ id: 'c1' }], constraints: { planningWindows: [morning] } });
    expect(codes(result, 'a')).toEqual(['DURATION_EXCEEDS_WINDOWS']);
  });

  it('proves closures leave no room', () => {
    const resources = [{ id: 'c1', unavailableIntervals: [{ start: at('08:20'), end: at('11:50') }] }];
    const result = generateSchedule({ items: simple(1), resources, constraints: { planningWindows: [morning] } });
    expect(result.unscheduled[0]!.reasons[0]).toMatchObject({ code: 'RESOURCE_UNAVAILABLE', certainty: 'PROVEN' });
  });

  it('proves locked bookings leave no room', () => {
    const items: SolverItem[] = [
      { id: 'l1', durationMinutes: 120, locked: true, assignment: { resourceId: 'c1', start: at('08:00') } },
      { id: 'l2', durationMinutes: 110, locked: true, assignment: { resourceId: 'c1', start: at('10:00') } },
      { id: 'a', durationMinutes: 30 },
    ];
    const result = generateSchedule({ items, resources: [{ id: 'c1' }], constraints: { planningWindows: [morning] } });
    expect(result.unscheduled[0]!.reasons[0]).toMatchObject({ code: 'LOCKED_BOOKING_CONFLICT', certainty: 'PROVEN', relatedItemIds: ['l1', 'l2'] });
  });

  it('explains a participant who cannot rest in time, and does not call it proven', () => {
    const items: SolverItem[] = [
      { id: 'a', durationMinutes: 100, participantIds: ['p'] },
      { id: 'b', durationMinutes: 100, participantIds: ['p'] },
    ];
    const result = generateSchedule({ items, resources: [{ id: 'c1' }, { id: 'c2' }], constraints: { minimumRestMinutes: 60, planningWindows: [morning] } });
    expect(result.assignments).toHaveLength(1);
    expect(result.unscheduled[0]!.reasons).toEqual([expect.objectContaining({ code: 'MINIMUM_REST_CONFLICT', certainty: 'HEURISTIC', participantIds: ['p'] })]);
  });

  it('returns a partial schedule, proves the shortfall when demand exceeds capacity, and never relaxes a rule', () => {
    const input = tournamentWorkload({ matches: 64, resources: 4, days: 1 });
    const result = generateSchedule(input);
    expect(result.status).toBe('PARTIAL');
    expect(result.valid).toBe(true);
    expect(revalidate(input, result).valid).toBe(true);
    expect(result.diagnostics.capacity.insufficient).toBe(true);
    expect(result.unscheduled.length).toBeGreaterThan(0);
    for (const entry of result.unscheduled) {
      expect(entry.reasons.length).toBeGreaterThan(0);
      for (const reason of entry.reasons) expect(['PROVEN', 'HEURISTIC']).toContain(reason.certainty);
    }
  });

  it('reports invalid input instead of planning around it', () => {
    const duplicate = generateSchedule({ items: [{ id: 'a', durationMinutes: 30 }, { id: 'a', durationMinutes: 30 }], resources: [{ id: 'c1' }], constraints: { planningWindows: [morning] } });
    expect(duplicate.status).toBe('INVALID_INPUT');
    expect(duplicate.inputIssues.map((issue) => issue.code)).toEqual(['DUPLICATE_ITEM_ID']);
    expect(duplicate.assignments).toEqual([]);

    const noHours = generateSchedule({ items: simple(1), resources: [{ id: 'c1' }] });
    expect(noHours.inputIssues.map((issue) => issue.code)).toEqual(['MISSING_HORIZON']);

    const badSeed = generateSchedule({ items: simple(1), resources: [{ id: 'c1' }], horizon: morning }, { seed: -1 });
    expect(badSeed.inputIssues.map((issue) => issue.code)).toEqual(['INVALID_OPTION']);

    const naive = generateSchedule({ items: [{ id: 'a', durationMinutes: 30, earliestStart: '2026-11-04T08:00:00' }], resources: [{ id: 'c1' }], horizon: morning });
    expect(naive.inputIssues.map((issue) => issue.code)).toEqual(['INVALID_ITEM_TIME']);
  });
});

describe('generateSchedule — optimisation', () => {
  it('improves on the greedy construction when it can, without breaking anything', () => {
    const input = tournamentWorkload({ matches: 128, resources: 6, days: 2 });
    const result = generateSchedule(input);
    expect(result.status).toBe('COMPLETE');
    expect(result.quality.final.softCost).toBeLessThan(result.quality.greedy.softCost);
    expect(result.quality.softCostImprovement).toBeGreaterThan(0);
    expect(revalidate(input, result).valid).toBe(true);
    expect(result.statistics.rejectedByValidation).toBe(0);
  });

  it('returns the greedy plan itself with no search budget', () => {
    const input = tournamentWorkload({ matches: 32, resources: 3, days: 1 });
    const result = generateSchedule(input, { budget: { maxIterations: 0 } });
    expect(result.statistics.iterations).toBe(0);
    expect(result.quality.final).toEqual(result.quality.greedy);
  });

  it('places more items than the greedy construction in a tight instance', () => {
    const result = generateSchedule(tournamentWorkload({ matches: 64, resources: 4, days: 1 }));
    expect(result.quality.placedImprovement).toBeGreaterThan(0);
  });

  it('stops at the evaluation budget', () => {
    const result = generateSchedule(tournamentWorkload({ matches: 64, resources: 4, days: 2 }), { budget: { maxEvaluations: 3000 } });
    expect(result.statistics.stopReason).toBe('EVALUATION_BUDGET');
    expect(result.valid).toBe(true);
  });

  it('lets weights steer the trade-off', () => {
    const input = tournamentWorkload({ matches: 48, resources: 3, days: 1, seed: 3 });
    const compact = generateSchedule(input, { weights: { makespan: 100, participantWait: 0 } });
    const relaxed = generateSchedule(input, { weights: { makespan: 0, participantWait: 10 } });
    expect(compact.quality.final.makespanMinutes).toBeLessThanOrEqual(relaxed.quality.final.makespanMinutes);
    expect(relaxed.quality.final.participantWaitMinutes).toBeLessThanOrEqual(compact.quality.final.participantWaitMinutes);
  });
});
