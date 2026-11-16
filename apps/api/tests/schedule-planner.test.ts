import { describe, expect, it } from 'vitest';

import { planSchedule, type PlanInput, type PlannableMatch } from '../src/application/schedule-planner.js';

const MIN = 60_000;
const START = Date.parse('2026-12-01T01:00:00.000Z');

/** A round robin for one group of four: three rounds of two matches. */
function group(categoryId: string, prefix: string, firstNumber = 1): PlannableMatch[] {
  const pairs = [[1, 2], [3, 4], [1, 3], [2, 4], [1, 4], [2, 3]];
  return pairs.map(([a, b], index) => ({
    id: `${prefix}-m${index + 1}`,
    categoryId,
    matchNumber: firstNumber + index,
    phase: 1000,
    playerIds: [`${prefix}-t${a}-p1`, `${prefix}-t${a}-p2`, `${prefix}-t${b}-p1`, `${prefix}-t${b}-p2`],
  }));
}

const base = (overrides: Partial<PlanInput>): PlanInput => ({
  matches: [],
  categoryIds: ['C'],
  courtIds: ['court1', 'court2'],
  startMs: START,
  durationMs: 30 * MIN,
  bufferMs: 0,
  restSlots: 1,
  mode: 'SEQUENTIAL',
  external: [],
  ...overrides,
});

/** Every pair of a player's matches, as start-time gaps. */
function playerGaps(input: PlanInput, result: ReturnType<typeof planSchedule>): number[] {
  const startOf = new Map(result.assignments.map((slot) => [slot.matchId, slot.startMs]));
  const byPlayer = new Map<string, number[]>();
  for (const match of input.matches) {
    for (const player of match.playerIds) byPlayer.set(player, [...(byPlayer.get(player) ?? []), startOf.get(match.id)!]);
  }
  return [...byPlayer.values()].flatMap((starts) => {
    const sorted = starts.sort((a, b) => a - b);
    return sorted.slice(1).map((start, index) => start - sorted[index]!);
  });
}

describe('planSchedule', () => {
  it('places every match, never a court twice at once, and rests every player', () => {
    const input = base({ matches: [...group('C', 'a'), ...group('C', 'b', 7)] });
    const result = planSchedule(input);
    expect(result.unplaced).toEqual([]);
    expect(result.assignments).toHaveLength(12);
    const courtSlots = result.assignments.map((slot) => `${slot.courtId}@${slot.startMs}`);
    expect(new Set(courtSlots).size).toBe(courtSlots.length);
    // One free slot between matches: at least two slots (60 minutes) apart.
    expect(Math.min(...playerGaps(input, result))).toBeGreaterThanOrEqual(60 * MIN);
  });

  it('allows back-to-back matches with no rest, but never overlapping ones', () => {
    const input = base({ matches: group('C', 'a'), restSlots: 0 });
    const result = planSchedule(input);
    expect(result.unplaced).toEqual([]);
    expect(Math.min(...playerGaps(input, result))).toBeGreaterThanOrEqual(30 * MIN);
  });

  it('runs categories one after another in sequential mode', () => {
    const input = base({ matches: [...group('B', 'b'), ...group('C', 'c')], categoryIds: ['C', 'B'], courtIds: ['k1', 'k2', 'k3', 'k4'], restSlots: 0 });
    const result = planSchedule(input);
    const first = result.assignments.slice(0, 2).map((slot) => slot.matchId);
    expect(first.every((id) => id.startsWith('c-'))).toBe(true);
  });

  it('alternates categories in interleaved mode', () => {
    const input = base({ matches: [...group('B', 'b'), ...group('C', 'c')], categoryIds: ['C', 'B'], mode: 'INTERLEAVED' });
    const result = planSchedule(input);
    expect(result.assignments.slice(0, 2).map((slot) => slot.matchId)).toEqual(['c-m1', 'b-m1']);
  });

  it('starts a knockout round only after the previous phase has been played', () => {
    const groupMatches = group('C', 'a');
    const semi: PlannableMatch = { id: 'semi', categoryId: 'C', matchNumber: 7, phase: 2001, playerIds: [] };
    const final: PlannableMatch = { id: 'final', categoryId: 'C', matchNumber: 8, phase: 2002, playerIds: [] };
    const result = planSchedule(base({ matches: [final, semi, ...groupMatches], courtIds: ['k1', 'k2', 'k3'] }));
    const at = new Map(result.assignments.map((slot) => [slot.matchId, slot.startMs]));
    const lastGroup = Math.max(...groupMatches.map((match) => at.get(match.id)!));
    expect(at.get('semi')!).toBeGreaterThanOrEqual(lastGroup + 30 * MIN);
    expect(at.get('final')!).toBeGreaterThanOrEqual(at.get('semi')! + 30 * MIN);
  });

  it('works around courts and players booked outside the plan', () => {
    const matches = group('C', 'a');
    const result = planSchedule(base({
      matches,
      courtIds: ['k1'],
      restSlots: 0,
      external: [
        { courtId: 'k1', categoryId: 'X', phase: 1000, startMs: START, playerIds: [] },
        { courtId: 'k9', categoryId: 'X', phase: 1000, startMs: START + 30 * MIN, playerIds: ['a-t1-p1'] },
      ],
    }));
    const first = result.assignments[0]!;
    expect(first.startMs).toBe(START + 30 * MIN);
    expect(matches.find((match) => match.id === first.matchId)!.playerIds).not.toContain('a-t1-p1');
  });

  it('stops at the end of the playing day and carries on the next day at the start time', () => {
    // 08:00 start, play until 10:00: four 30-minute slots a day on one court.
    const matches = [...group('C', 'a'), ...group('C', 'b', 7)];
    const result = planSchedule(base({ matches, courtIds: ['k1'], restSlots: 0, dayWindowMs: 120 * MIN }));
    expect(result.unplaced).toEqual([]);
    const offsets = result.assignments.map((slot) => (slot.startMs - START) / MIN);
    expect(offsets.slice(0, 6)).toEqual([0, 30, 60, 90, 1440, 1470]);
    expect(offsets.every((offset) => offset % 1440 <= 90)).toBe(true);
  });

  it('reports what cannot be placed instead of looping forever', () => {
    const blocked: PlannableMatch = { id: 'x', categoryId: 'C', matchNumber: 1, phase: 1000, playerIds: ['p'] };
    const result = planSchedule(base({
      matches: [blocked],
      // With one rest slot the player is free again only from slot 2.
      maxSlots: 2,
      external: [{ courtId: null, categoryId: 'X', phase: 1000, startMs: START, playerIds: ['p'] }],
      durationMs: 600 * MIN,
    }));
    expect(result.unplaced).toEqual(['x']);
  });
});
