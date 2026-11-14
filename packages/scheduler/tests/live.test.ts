import { describe, expect, it } from 'vitest';

import { projectLiveSchedule, type LiveItem, type LiveProjectionInput } from '../src/index.js';
import { SeededRandom } from '../src/random.js';

const at = (time: string) => `2026-11-04T${time}:00.000Z`;
const item = (id: string, overrides: Partial<LiveItem> = {}): LiveItem => ({ id, resourceId: 'c1', plannedStart: at('09:00'), plannedDurationMinutes: 30, participantIds: [`${id}-a`, `${id}-b`], state: 'NOT_STARTED', ...overrides });
const input = (asOf: string, items: LiveItem[], extra: Partial<LiveProjectionInput> = {}): LiveProjectionInput => ({
  asOf: at(asOf), items, resources: [{ id: 'c1' }, { id: 'c2' }], constraints: { minimumRestMinutes: 20, resourceChangeoverMinutes: 5 }, ...extra,
});
const codes = (result: ReturnType<typeof projectLiveSchedule>) => result.findings.map((finding) => `${finding.severity}:${finding.code}:${finding.itemIds.join('>')}`);

describe('projectLiveSchedule', () => {
  it('reports nothing for a schedule running on time', () => {
    const result = projectLiveSchedule(input('09:10', [
      item('a', { state: 'RUNNING', actualStart: at('09:00') }),
      item('b', { plannedStart: at('09:35') }),
    ]));
    expect(result.findings.filter((finding) => finding.severity !== 'INFO')).toEqual([]);
    expect(result.items.find((entry) => entry.id === 'a')).toMatchObject({ operational: 'ON_TIME', projectedEnd: at('09:30'), estimated: true, elapsedMinutes: 10, remainingMinutes: 20 });
    expect(result.items.find((entry) => entry.id === 'b')).toMatchObject({ operational: 'ON_TIME', projectedStart: at('09:35'), startDelayMinutes: 0 });
    expect(codes(result)).toEqual(['INFO:UNCERTAIN_END:a']);
  });

  it('confirms a missed start and projects it from now, without calling the projection a fact', () => {
    const result = projectLiveSchedule(input('09:20', [item('a')]));
    expect(codes(result)).toEqual(['CONFIRMED:START_MISSED:a']);
    expect(result.items[0]).toMatchObject({ operational: 'DELAYED', projectedStart: at('09:20'), startDelayMinutes: 20, estimated: false });
    expect(result.findings[0]!.minutes).toBe(20);
  });

  it('confirms an overrun and projects the court release risk for the next booking', () => {
    const result = projectLiveSchedule(input('09:40', [
      item('a', { state: 'RUNNING', actualStart: at('09:00') }),
      item('b', { plannedStart: at('09:35'), participantIds: ['x', 'y'] }),
    ]));
    // b is exactly at the 5-minute grace: not yet a missed start, but the court will not be free.
    expect(codes(result)).toEqual(['CONFIRMED:OVERRUN:a', 'PROJECTED:RESOURCE_RELEASE_RISK:b>a', 'INFO:UNCERTAIN_END:a']);
    // Past its planned end a running match is assumed to need at least 5 more minutes; then 5 of changeover.
    expect(result.items.find((entry) => entry.id === 'a')).toMatchObject({ projectedEnd: at('09:45'), operational: 'AT_RISK', remainingMinutes: 5 });
    expect(result.items.find((entry) => entry.id === 'b')).toMatchObject({ projectedStart: at('09:50'), estimated: true, operational: 'AT_RISK' });
    expect(result.resources.find((resource) => resource.resourceId === 'c1')).toMatchObject({ runningItemId: 'a', projectedReleaseAt: at('09:50'), estimated: true, nextItemId: 'b' });
  });

  it('separates a player still playing from a player who only lacks rest', () => {
    const busy = projectLiveSchedule(input('09:10', [
      item('a', { state: 'RUNNING', actualStart: at('09:00'), participantIds: ['p'], plannedDurationMinutes: 40 }),
      item('b', { resourceId: 'c2', plannedStart: at('09:30'), participantIds: ['p'] }),
    ]));
    expect(codes(busy)).toContain('PROJECTED:PARTICIPANT_BUSY_RISK:b>a');
    const resting = projectLiveSchedule(input('09:10', [
      item('a', { state: 'RUNNING', actualStart: at('09:00'), participantIds: ['p'] }),
      item('b', { resourceId: 'c2', plannedStart: at('09:40'), participantIds: ['p'] }),
    ]));
    expect(codes(resting)).toContain('PROJECTED:PARTICIPANT_REST_RISK:b>a');
    expect(resting.items.find((entry) => entry.id === 'b')!.projectedStart).toBe(at('09:50'));
  });

  it('carries delay down a knockout dependency', () => {
    const result = projectLiveSchedule(input('09:40', [
      item('semi', { state: 'RUNNING', actualStart: at('09:10') }),
      item('final', { resourceId: 'c2', plannedStart: at('09:55'), participantIds: [], hasUnresolvedParticipants: true }),
    ], { dependencies: [{ predecessorId: 'semi', successorId: 'final', carriesParticipants: true }] }));
    expect(codes(result)).toContain('PROJECTED:DEPENDENCY_RISK:final>semi');
    expect(result.items.find((entry) => entry.id === 'final')!.projectedStart).toBe(at('10:05'));
    expect(result.unresolvedItemIds).toEqual(['final']);
  });

  it('lets an early finish free the court without inventing earlier starts', () => {
    const result = projectLiveSchedule(input('09:20', [
      item('a', { state: 'COMPLETED', actualStart: at('09:00'), actualEnd: at('09:18') }),
      item('b', { plannedStart: at('09:35') }),
    ]));
    expect(result.findings).toEqual([]);
    expect(result.items.find((entry) => entry.id === 'b')).toMatchObject({ projectedStart: at('09:35'), operational: 'ON_TIME' });
    expect(result.items.find((entry) => entry.id === 'a')).toMatchObject({ operational: 'DONE', estimated: false, projectedEnd: at('09:18') });
  });

  it('treats a walkover (finished, never started) as occupying nothing', () => {
    const result = projectLiveSchedule(input('09:05', [
      item('a', { state: 'COMPLETED', actualStart: null, actualEnd: at('09:01'), participantIds: ['p'] }),
      item('b', { plannedStart: at('09:10'), participantIds: ['p'] }),
    ]));
    expect(result.findings).toEqual([]);
  });

  it('confirms a booking inside a closure, and projects a closure that a delay runs into', () => {
    const resources = [{ id: 'c1', unavailableIntervals: [{ start: at('10:00'), end: at('11:00') }] }, { id: 'c2' }];
    const inside = projectLiveSchedule(input('09:00', [item('a', { plannedStart: at('10:15') })], { resources }));
    expect(codes(inside)).toEqual(['CONFIRMED:CLOSURE_CONFLICT:a']);
    const pushed = projectLiveSchedule(input('09:50', [item('a', { state: 'RUNNING', actualStart: at('09:00'), plannedDurationMinutes: 40 }), item('b', { plannedStart: at('09:25') })], { resources }));
    expect(pushed.items.find((entry) => entry.id === 'b')!.projectedStart).toBe(at('11:00'));
    expect(codes(pushed)).toContain('PROJECTED:CLOSURE_RISK:b');
  });

  it('flags a booking projected to end after its session', () => {
    const result = projectLiveSchedule(input('11:40', [item('a', { plannedStart: at('11:30') })], { constraints: { planningWindows: [{ start: at('08:00'), end: at('12:00') }] } }));
    expect(codes(result)).toEqual(['CONFIRMED:START_MISSED:a', 'PROJECTED:WINDOW_OVERRUN_RISK:a']);
    expect(result.findings[1]!.minutes).toBe(10);
  });

  it('ignores cancelled items and items without a booking', () => {
    const result = projectLiveSchedule(input('10:00', [item('x', { state: 'CANCELLED' }), item('y', { plannedStart: null, resourceId: null })]));
    expect(result.findings).toEqual([]);
    expect(result.items.map((entry) => entry.operational).sort()).toEqual(['DONE', 'UNSCHEDULED']);
  });

  it('summarises, and does not depend on input order', () => {
    const items = [
      item('a', { state: 'RUNNING', actualStart: at('09:05') }),
      item('b', { plannedStart: at('09:35') }),
      item('c', { resourceId: 'c2', plannedStart: at('09:00') }),
      item('d', { state: 'COMPLETED', actualStart: at('08:00'), actualEnd: at('08:40'), plannedStart: at('08:00') }),
    ];
    const result = projectLiveSchedule(input('09:30', items));
    expect(result.summary).toMatchObject({ running: 1, notStarted: 2, completed: 1, delayed: 1 });
    const random = new SeededRandom(3);
    expect(projectLiveSchedule(input('09:30', random.shuffle(items)))).toEqual(result);
  });
});
