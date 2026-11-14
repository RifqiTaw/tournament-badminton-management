import { describe, expect, it } from 'vitest';

import {
  validateSchedule,
  validateScheduleChange,
  type ScheduledItem,
  type ScheduleValidationInput,
  type SchedulingResource,
} from '../src/index.js';

/** `at(9, 30)` → 2026-11-04T09:30:00.000Z */
function at(hour: number, minute = 0): string {
  return `2026-11-04T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00.000Z`;
}

function item(id: string, fields: Partial<Omit<ScheduledItem, 'id'>> & { from?: [number, number]; to?: [number, number] } = {}): ScheduledItem {
  const { from, to, ...rest } = fields;
  return {
    id,
    ...(from !== undefined && to !== undefined ? { interval: { start: at(...from), end: at(...to) } } : {}),
    ...rest,
  };
}

const COURTS: SchedulingResource[] = [{ id: 'court-1' }, { id: 'court-2' }];

function codes(input: ScheduleValidationInput) {
  return validateSchedule(input).violations.map((violation) => violation.code);
}

describe('resource overlap', () => {
  it('rejects two items on one resource at overlapping times', () => {
    const result = validateSchedule({
      resources: COURTS,
      items: [
        item('a', { resourceId: 'court-1', from: [9, 0], to: [9, 30] }),
        item('b', { resourceId: 'court-1', from: [9, 20], to: [9, 50] }),
      ],
    });
    expect(result.valid).toBe(false);
    expect(result.violations).toEqual([expect.objectContaining({ code: 'RESOURCE_OVERLAP', itemIds: ['a', 'b'], resourceId: 'court-1', severity: 'ERROR' })]);
  });

  it('treats intervals as half-open: back-to-back bookings do not overlap', () => {
    expect(validateSchedule({
      resources: COURTS,
      items: [
        item('a', { resourceId: 'court-1', from: [9, 0], to: [9, 30] }),
        item('b', { resourceId: 'court-1', from: [9, 30], to: [10, 0] }),
      ],
    }).valid).toBe(true);
  });

  it('allows the same time on different resources, and on a non-exclusive resource', () => {
    expect(validateSchedule({
      resources: [...COURTS, { id: 'hall', exclusive: false }],
      items: [
        item('a', { resourceId: 'court-1', from: [9, 0], to: [9, 30] }),
        item('b', { resourceId: 'court-2', from: [9, 0], to: [9, 30] }),
        item('c', { resourceId: 'hall', from: [9, 0], to: [9, 30] }),
        item('d', { resourceId: 'hall', from: [9, 0], to: [9, 30] }),
      ],
    }).valid).toBe(true);
  });

  it('reports every overlapping pair when three items pile up', () => {
    const result = validateSchedule({
      resources: COURTS,
      items: [
        item('a', { resourceId: 'court-1', from: [9, 0], to: [10, 0] }),
        item('b', { resourceId: 'court-1', from: [9, 10], to: [9, 20] }),
        item('c', { resourceId: 'court-1', from: [9, 15], to: [9, 40] }),
      ],
    });
    expect(result.violations.map((violation) => violation.itemIds)).toEqual([['a', 'b'], ['a', 'c'], ['b', 'c']]);
  });
});

describe('resource validity', () => {
  it('rejects unknown and unavailable resources, even for items without a time', () => {
    const result = validateSchedule({
      resources: [{ id: 'court-1' }, { id: 'closed', available: false }],
      items: [item('a', { resourceId: 'nowhere' }), item('b', { resourceId: 'closed', from: [9, 0], to: [9, 30] })],
    });
    expect(result.violations.map((violation) => [violation.code, violation.itemIds, violation.resourceId])).toEqual([
      ['UNKNOWN_RESOURCE', ['a'], 'nowhere'],
      ['RESOURCE_UNAVAILABLE', ['b'], 'closed'],
    ]);
  });
});

describe('resource changeover and unavailable times', () => {
  const back = (gap: number) => [
    item('a', { resourceId: 'court-1', from: [9, 0], to: [9, 30] }),
    item('b', { resourceId: 'court-1', from: [9, 30 + gap], to: [10, gap] }),
  ];

  it('requires the changeover between two items on one resource, but not on different ones', () => {
    const result = validateSchedule({ resources: COURTS, items: back(5), constraints: { resourceChangeoverMinutes: 10 } });
    expect(result.violations).toEqual([expect.objectContaining({ code: 'RESOURCE_CHANGEOVER', itemIds: ['a', 'b'], requiredGapMinutes: 10, actualGapMinutes: 5 })]);
    expect(validateSchedule({ resources: COURTS, items: back(10), constraints: { resourceChangeoverMinutes: 10 } }).valid).toBe(true);
    expect(validateSchedule({ resources: COURTS, items: back(0) }).valid).toBe(true);
    const otherCourt = [back(0)[0]!, { ...back(0)[1]!, resourceId: 'court-2' }];
    expect(validateSchedule({ resources: COURTS, items: otherCourt, constraints: { resourceChangeoverMinutes: 10 } }).valid).toBe(true);
  });

  it('refuses an item during a time its resource is unavailable, touching edges allowed', () => {
    const resources = [{ id: 'court-1', unavailableIntervals: [{ start: at(12, 0), end: at(13, 0) }] }];
    const result = validateSchedule({ resources, items: [item('lunch', { resourceId: 'court-1', from: [12, 30], to: [13, 0] })] });
    expect(result.violations).toEqual([expect.objectContaining({ code: 'RESOURCE_UNAVAILABLE_WINDOW', itemIds: ['lunch'], resourceId: 'court-1', value: `${at(12, 0)}/${at(13, 0)}` })]);
    expect(validateSchedule({ resources, items: [item('before', { resourceId: 'court-1', from: [11, 30], to: [12, 0] }), item('after', { resourceId: 'court-1', from: [13, 0], to: [13, 30] })] }).valid).toBe(true);
  });

  it('reports a malformed unavailable time instead of ignoring it', () => {
    expect(codes({ resources: [{ id: 'court-1', unavailableIntervals: [{ start: '2026-11-04T12:00:00', end: at(13) }] }], items: [] })).toEqual(['INVALID_TIMESTAMP']);
  });
});

describe('planning windows', () => {
  // Two sessions with a lunch break between them.
  const windows = [{ start: at(8), end: at(12) }, { start: at(13), end: at(17) }];

  it('accepts items inside a window, refuses ones in a break or straddling two windows', () => {
    const result = validateSchedule({
      resources: [],
      constraints: { planningWindows: windows },
      items: [
        item('morning', { from: [11, 30], to: [12, 0] }),
        item('break', { from: [12, 15], to: [12, 45] }),
        item('straddle', { from: [11, 45], to: [13, 15] }),
        item('unscheduled'),
      ],
    });
    expect(result.violations.map((violation) => [violation.code, violation.itemIds])).toEqual([
      ['OUTSIDE_PLANNING_WINDOW', ['break']],
      ['OUTSIDE_PLANNING_WINDOW', ['straddle']],
    ]);
  });

  it('distinguishes no windows (no constraint) from an empty list (nothing may be scheduled)', () => {
    const items = [item('a', { from: [9, 0], to: [9, 30] })];
    expect(validateSchedule({ resources: [], items }).valid).toBe(true);
    expect(codes({ resources: [], items, constraints: { planningWindows: [] } })).toEqual(['OUTSIDE_PLANNING_WINDOW']);
  });

  it('spans days: a window is any instant range', () => {
    const multiDay = [{ start: '2026-11-04T08:00:00+07:00', end: '2026-11-04T17:00:00+07:00' }, { start: '2026-11-05T08:00:00+07:00', end: '2026-11-05T17:00:00+07:00' }];
    const dayTwo = { id: 'day-two', interval: { start: '2026-11-05T09:00:00+07:00', end: '2026-11-05T09:30:00+07:00' } };
    const overnight = { id: 'overnight', interval: { start: '2026-11-04T23:00:00+07:00', end: '2026-11-04T23:30:00+07:00' } };
    expect(validateSchedule({ resources: [], items: [dayTwo, overnight], constraints: { planningWindows: multiDay } }).violations.map((violation) => violation.itemIds)).toEqual([['overnight']]);
  });
});

describe('participant overlap', () => {
  it('rejects one participant in two overlapping items, whatever the grouping (singles and doubles)', () => {
    const result = validateSchedule({
      resources: COURTS,
      items: [
        // Singles: player p1 alone. Doubles in another category: p1 with partner p2.
        item('singles', { resourceId: 'court-1', from: [9, 0], to: [9, 30], participantIds: ['p1', 'p9'] }),
        item('doubles', { resourceId: 'court-2', from: [9, 15], to: [9, 45], participantIds: ['p1', 'p2', 'p3', 'p4'] }),
      ],
    });
    expect(result.violations).toEqual([expect.objectContaining({ code: 'PARTICIPANT_OVERLAP', itemIds: ['doubles', 'singles'], participantIds: ['p1'] })]);
  });

  it('names every shared participant once per pair of items (doubles partners together elsewhere)', () => {
    const result = validateSchedule({
      resources: COURTS,
      items: [
        item('md', { resourceId: 'court-1', from: [9, 0], to: [9, 30], participantIds: ['p1', 'p2', 'p3', 'p4'] }),
        item('xd', { resourceId: 'court-2', from: [9, 0], to: [9, 30], participantIds: ['p2', 'p1', 'p5', 'p6'] }),
      ],
    });
    expect(result.violations).toHaveLength(1);
    expect(result.violations[0]).toMatchObject({ code: 'PARTICIPANT_OVERLAP', participantIds: ['p1', 'p2'] });
  });

  it('ignores items without a time', () => {
    expect(validateSchedule({
      resources: COURTS,
      items: [item('a', { participantIds: ['p1'] }), item('b', { from: [9, 0], to: [9, 30], participantIds: ['p1'] })],
    }).valid).toBe(true);
  });
});

describe('participant rest', () => {
  const pair = (gapMinutes: number, order: 'forward' | 'reverse' = 'forward') => {
    const first = item('first', { from: [9, 0], to: [9, 30], participantIds: ['p1'] });
    const second = item('second', { from: [9, 30 + gapMinutes], to: [10, 0 + gapMinutes], participantIds: ['p1'] });
    return order === 'forward' ? [first, second] : [second, first];
  };

  it('defaults to no rest requirement', () => {
    expect(validateSchedule({ resources: [], items: pair(0) }).valid).toBe(true);
  });

  it('rejects a gap shorter than the configured rest, in either input order, with the same result', () => {
    const forward = validateSchedule({ resources: [], items: pair(10), constraints: { minimumRestMinutes: 20 } });
    const reverse = validateSchedule({ resources: [], items: pair(10, 'reverse'), constraints: { minimumRestMinutes: 20 } });
    expect(forward.violations).toEqual([expect.objectContaining({ code: 'PARTICIPANT_REST', itemIds: ['first', 'second'], requiredGapMinutes: 20, actualGapMinutes: 10 })]);
    expect(reverse).toEqual(forward);
  });

  it('accepts a gap exactly equal to the rest', () => {
    expect(validateSchedule({ resources: [], items: pair(20), constraints: { minimumRestMinutes: 20 } }).valid).toBe(true);
  });

  it('rejects an invalid rest value instead of ignoring it', () => {
    expect(codes({ resources: [], items: [], constraints: { minimumRestMinutes: -5 } })).toEqual(['INVALID_CONSTRAINT']);
    expect(codes({ resources: [], items: [], constraints: { minimumRestMinutes: Number.NaN } })).toEqual(['INVALID_CONSTRAINT']);
  });
});

describe('dependencies', () => {
  // Semi-final A and B feed the final.
  const semis = [
    item('sf-a', { resourceId: 'court-1', from: [9, 0], to: [9, 30], participantIds: ['a1', 'a2'] }),
    item('sf-b', { resourceId: 'court-2', from: [9, 0], to: [9, 40], participantIds: ['b1', 'b2'] }),
  ];
  const feeds = [
    { predecessorId: 'sf-a', successorId: 'final', carriesParticipants: true },
    { predecessorId: 'sf-b', successorId: 'final', carriesParticipants: true },
  ];

  it('accepts a successor that starts once every predecessor has ended', () => {
    const final = item('final', { resourceId: 'court-1', from: [9, 40], to: [10, 10], hasUnresolvedParticipants: true });
    expect(validateSchedule({ resources: COURTS, items: [...semis, final], dependencies: feeds }).valid).toBe(true);
  });

  it('rejects a successor that starts before a predecessor ends', () => {
    const final = item('final', { resourceId: 'court-1', from: [9, 30], to: [10, 0], hasUnresolvedParticipants: true });
    const result = validateSchedule({ resources: COURTS, items: [...semis, final], dependencies: feeds });
    expect(result.violations).toEqual([expect.objectContaining({ code: 'DEPENDENCY_ORDER', predecessorId: 'sf-b', successorId: 'final', requiredGapMinutes: 0, actualGapMinutes: -10 })]);
  });

  it('adds the participant rest to a participant-carrying dependency only', () => {
    const final = item('final', { resourceId: 'court-1', from: [9, 50], to: [10, 20], hasUnresolvedParticipants: true });
    const carrying = validateSchedule({ resources: COURTS, items: [...semis, final], dependencies: feeds, constraints: { minimumRestMinutes: 20 } });
    // sf-a ends 9:30 (20 minutes of rest: enough); sf-b ends 9:40 (10 minutes: not).
    expect(carrying.violations.map((violation) => [violation.code, violation.predecessorId, violation.actualGapMinutes])).toEqual([['DEPENDENCY_ORDER', 'sf-b', 10]]);
    const plain = validateSchedule({
      resources: COURTS,
      items: [...semis, final],
      dependencies: feeds.map((dependency) => ({ ...dependency, carriesParticipants: false })),
      constraints: { minimumRestMinutes: 20 },
    });
    expect(plain.valid).toBe(true);
  });

  it('honours a dependency gap of its own', () => {
    const final = item('final', { from: [9, 45], to: [10, 15] });
    const result = validateSchedule({ resources: COURTS, items: [...semis, final], dependencies: [{ predecessorId: 'sf-a', successorId: 'final', minimumGapMinutes: 30 }] });
    expect(result.violations).toEqual([expect.objectContaining({ code: 'DEPENDENCY_ORDER', requiredGapMinutes: 30, actualGapMinutes: 15 })]);
  });

  it('rejects a scheduled successor whose predecessor has no time, but not an unscheduled successor', () => {
    const unscheduledSemi = item('sf-a', { participantIds: ['a1', 'a2'] });
    const final = item('final', { from: [12, 0], to: [12, 30], hasUnresolvedParticipants: true });
    expect(codes({ resources: COURTS, items: [unscheduledSemi, semis[1]!, final], dependencies: feeds })).toEqual(['DEPENDENCY_NOT_SCHEDULED']);
    expect(validateSchedule({ resources: COURTS, items: [unscheduledSemi, semis[1]!, item('final')], dependencies: feeds }).valid).toBe(true);
  });

  it('detects cycles without looping, including self-dependencies', () => {
    const items = [item('a', { from: [9, 0], to: [9, 30] }), item('b', { from: [10, 0], to: [10, 30] }), item('c', { from: [11, 0], to: [11, 30] }), item('d')];
    const result = validateSchedule({
      resources: [],
      items,
      dependencies: [
        { predecessorId: 'a', successorId: 'b' },
        { predecessorId: 'b', successorId: 'c' },
        { predecessorId: 'c', successorId: 'a' },
        { predecessorId: 'd', successorId: 'd' },
      ],
    });
    const cycles = result.violations.filter((violation) => violation.code === 'DEPENDENCY_CYCLE');
    expect(cycles.map((violation) => violation.itemIds)).toEqual([['a', 'b', 'c'], ['d']]);
    expect(result.valid).toBe(false);
  });

  it('does not report items merely downstream of a cycle as part of it', () => {
    const result = validateSchedule({
      resources: [],
      items: [item('a'), item('b'), item('tail')],
      dependencies: [
        { predecessorId: 'a', successorId: 'b' },
        { predecessorId: 'b', successorId: 'a' },
        { predecessorId: 'b', successorId: 'tail' },
      ],
    });
    expect(result.violations).toEqual([expect.objectContaining({ code: 'DEPENDENCY_CYCLE', itemIds: ['a', 'b'] })]);
  });

  it('rejects dependencies on unknown items', () => {
    const result = validateSchedule({ resources: [], items: [item('a')], dependencies: [{ predecessorId: 'ghost', successorId: 'a' }] });
    expect(result.violations).toEqual([expect.objectContaining({ code: 'UNKNOWN_DEPENDENCY_ITEM', value: 'ghost' })]);
  });
});

describe('unresolved participants', () => {
  const feeds = [
    { predecessorId: 'sf-a', successorId: 'final', carriesParticipants: true },
    { predecessorId: 'sf-b', successorId: 'final', carriesParticipants: true },
  ];

  it('reports partial coverage and warns when a possible finalist is booked elsewhere at that time', () => {
    const result = validateSchedule({
      resources: COURTS,
      dependencies: feeds,
      items: [
        item('sf-a', { resourceId: 'court-1', from: [9, 0], to: [9, 30], participantIds: ['a1'] }),
        item('sf-b', { resourceId: 'court-2', from: [9, 0], to: [9, 30], participantIds: ['b1'] }),
        item('final', { resourceId: 'court-1', from: [10, 0], to: [10, 30], hasUnresolvedParticipants: true }),
        // b1 is also entered in another category at the final's time.
        item('other-category', { resourceId: 'court-2', from: [10, 15], to: [10, 45], participantIds: ['b1', 'z9'] }),
      ],
    });
    expect(result.valid).toBe(true); // b1 may lose the semi-final: an advisory, not a proven conflict
    expect(result.participantCoverage).toBe('PARTIAL');
    expect(result.unresolvedItemIds).toEqual(['final']);
    expect(result.warnings).toEqual([expect.objectContaining({ code: 'POTENTIAL_PARTICIPANT_CONFLICT', severity: 'WARNING', itemIds: ['final', 'other-category'], participantIds: ['b1'] })]);
  });

  it('follows unresolved predecessors back to the participants they could produce', () => {
    const result = validateSchedule({
      resources: [],
      dependencies: [
        { predecessorId: 'qf', successorId: 'sf', carriesParticipants: true },
        { predecessorId: 'sf', successorId: 'final', carriesParticipants: true },
      ],
      items: [
        item('qf', { from: [8, 0], to: [8, 30], participantIds: ['q1'] }),
        item('sf', { from: [9, 0], to: [9, 30], hasUnresolvedParticipants: true }),
        item('final', { from: [10, 0], to: [10, 30], hasUnresolvedParticipants: true }),
        item('elsewhere', { from: [10, 0], to: [10, 30], participantIds: ['q1'] }),
      ],
    });
    expect(result.warnings.map((warning) => warning.itemIds)).toEqual([['elsewhere', 'final']]);
  });

  it('claims complete coverage only when every scheduled item has known participants', () => {
    expect(validateSchedule({ resources: [], items: [item('a', { from: [9, 0], to: [9, 30], participantIds: ['p'] }), item('later', { hasUnresolvedParticipants: true })] }).participantCoverage).toBe('COMPLETE');
  });
});

describe('input validation', () => {
  it('rejects timestamps that are not unambiguous instants', () => {
    for (const bad of ['2026-11-04T09:00:00', '2026-11-04 09:00:00Z', '2026-02-30T09:00:00Z', '2026-11-04T24:00:00Z', 'tomorrow', '']) {
      const result = validateSchedule({ resources: [], items: [{ id: 'a', interval: { start: bad, end: at(10) } }] });
      expect(result.violations, bad).toEqual([expect.objectContaining({ code: 'INVALID_TIMESTAMP', itemIds: ['a'], value: bad })]);
    }
  });

  it('accepts explicit offsets and compares instants, not text', () => {
    const result = validateSchedule({
      resources: COURTS,
      items: [
        { id: 'utc', resourceId: 'court-1', interval: { start: '2026-11-04T02:00:00Z', end: '2026-11-04T02:30:00Z' } },
        { id: 'jakarta', resourceId: 'court-1', interval: { start: '2026-11-04T09:15:00+07:00', end: '2026-11-04T09:45:00+07:00' } },
      ],
    });
    expect(result.violations.map((violation) => violation.code)).toEqual(['RESOURCE_OVERLAP']);
  });

  it('rejects zero and negative durations', () => {
    expect(codes({ resources: [], items: [item('zero', { from: [9, 0], to: [9, 0] }), item('negative', { from: [10, 0], to: [9, 0] })] })).toEqual(['NON_POSITIVE_DURATION', 'NON_POSITIVE_DURATION']);
  });

  it('reports duplicate item ids and leaves both copies out of every check', () => {
    const result = validateSchedule({
      resources: COURTS,
      items: [
        item('dup', { resourceId: 'court-1', from: [9, 0], to: [9, 30] }),
        item('dup', { resourceId: 'court-1', from: [9, 0], to: [9, 30] }),
      ],
    });
    expect(result.violations).toEqual([expect.objectContaining({ code: 'DUPLICATE_ITEM_ID', itemIds: ['dup'] })]);
  });

  it('reports invalid identifiers and duplicate resources', () => {
    const result = validateSchedule({
      resources: [{ id: 'court-1' }, { id: 'court-1', available: false }, { id: '' }],
      items: [{ id: '' }, item('a', { resourceId: 'court-1', participantIds: [''] })],
    });
    expect(result.violations.map((violation) => violation.code)).toEqual(['INVALID_IDENTIFIER', 'INVALID_IDENTIFIER', 'INVALID_IDENTIFIER', 'DUPLICATE_RESOURCE_ID', 'RESOURCE_UNAVAILABLE']);
  });
});

describe('change validation', () => {
  const baseline: ScheduledItem[] = [
    item('live', { resourceId: 'court-1', from: [9, 0], to: [9, 30], participantIds: ['p1'], locked: true }),
    item('open', { resourceId: 'court-2', from: [9, 0], to: [9, 30], participantIds: ['p2'] }),
  ];

  it('rejects moving a locked item, and dropping one from the proposal', () => {
    const moved = validateScheduleChange({ resources: COURTS, baseline, items: [{ ...baseline[0]!, resourceId: 'court-2' }, baseline[1]!] });
    expect(moved.violations.map((violation) => violation.code)).toContain('LOCKED_ITEM_CHANGED');
    const dropped = validateScheduleChange({ resources: COURTS, baseline, items: [baseline[1]!] });
    expect(dropped.violations).toEqual([expect.objectContaining({ code: 'LOCKED_ITEM_CHANGED', itemIds: ['live'], value: 'removed' })]);
  });

  it('accepts an unchanged locked item, including the same instant written with another offset', () => {
    const rewritten = { ...baseline[0]!, interval: { start: '2026-11-04T16:00:00+07:00', end: '2026-11-04T16:30:00+07:00' } };
    expect(validateScheduleChange({ resources: COURTS, baseline, items: [rewritten, baseline[1]!] }).valid).toBe(true);
  });

  it('reports only violations that involve a changed item', () => {
    // Already in the baseline: two items overlapping on court 1. Not this change's problem.
    const existing = [
      item('x', { resourceId: 'court-1', from: [12, 0], to: [12, 30] }),
      item('y', { resourceId: 'court-1', from: [12, 10], to: [12, 40] }),
      item('z', { resourceId: 'court-2', from: [14, 0], to: [14, 30] }),
    ];
    const harmless = validateScheduleChange({ resources: COURTS, baseline: existing, items: [existing[0]!, existing[1]!, { ...existing[2]!, interval: { start: at(15), end: at(15, 30) } }] });
    expect(harmless.valid).toBe(true);
    const harmful = validateScheduleChange({ resources: COURTS, baseline: existing, items: [existing[0]!, existing[1]!, { ...existing[2]!, resourceId: 'court-1', interval: { start: at(12, 20), end: at(12, 50) } }] });
    expect(harmful.violations.map((violation) => violation.itemIds)).toEqual([['x', 'z'], ['y', 'z']]);
  });

  it('checks resource validity only for an item whose resource changed', () => {
    const closed = [{ id: 'court-1', available: false }, { id: 'court-2' }];
    const timeOnly = validateScheduleChange({ resources: closed, baseline: [baseline[1]!, item('a', { resourceId: 'court-1' })], items: [baseline[1]!, item('a', { resourceId: 'court-1', from: [11, 0], to: [11, 30] })] });
    expect(timeOnly.valid).toBe(true);
    const moved = validateScheduleChange({ resources: closed, baseline: [baseline[1]!], items: [{ ...baseline[1]!, resourceId: 'court-1' }] });
    expect(moved.violations.map((violation) => violation.code)).toEqual(['RESOURCE_UNAVAILABLE']);
  });

  it('treats an item missing from the baseline as new', () => {
    const result = validateScheduleChange({ resources: COURTS, baseline, items: [...baseline, item('new', { resourceId: 'court-2', from: [9, 15], to: [9, 45] })] });
    expect(result.violations).toEqual([expect.objectContaining({ code: 'RESOURCE_OVERLAP', itemIds: ['new', 'open'] })]);
  });
});

describe('determinism', () => {
  const input: ScheduleValidationInput = {
    resources: [{ id: 'court-1' }, { id: 'court-2' }],
    constraints: { minimumRestMinutes: 15 },
    dependencies: [{ predecessorId: 'a', successorId: 'c', carriesParticipants: true }],
    items: [
      item('a', { resourceId: 'court-1', from: [9, 0], to: [9, 30], participantIds: ['p1', 'p2'] }),
      item('b', { resourceId: 'court-1', from: [9, 20], to: [9, 50], participantIds: ['p1', 'p3'] }),
      item('c', { resourceId: 'court-2', from: [9, 35], to: [10, 5], participantIds: ['p3'], hasUnresolvedParticipants: true }),
      item('d', { resourceId: 'court-2', from: [10, 0], to: [10, 30], participantIds: ['p2'] }),
    ],
  };

  it('returns the same result for the same input', () => {
    expect(validateSchedule(input)).toEqual(validateSchedule(input));
  });

  it('does not depend on the order of items, resources or dependencies', () => {
    const reversed = {
      ...input,
      items: [...input.items].reverse(),
      resources: [...input.resources].reverse(),
      dependencies: [...(input.dependencies ?? [])].reverse(),
    };
    expect(validateSchedule(reversed)).toEqual(validateSchedule(input));
  });

  it('does not mutate its input', () => {
    const frozen = JSON.parse(JSON.stringify(input)) as ScheduleValidationInput;
    validateSchedule(input);
    expect(input).toEqual(frozen);
  });
});
