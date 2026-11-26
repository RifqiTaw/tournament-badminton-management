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
  sessions: [{ startMs: START, endMs: null }],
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

  it('plays each session at its own hours, breaks included, and moves on when one is full', () => {
    // Day 1: 08:00–10:00 with a break, then 11:00–12:00. Day 2 starts later, at 13:00.
    const day2 = START + 1440 * MIN + 300 * MIN;
    const sessions = [
      { startMs: START, endMs: START + 60 * MIN },
      { startMs: START + 180 * MIN, endMs: START + 240 * MIN },
      { startMs: day2, endMs: day2 + 600 * MIN },
    ];
    const matches = [...group('C', 'a'), ...group('C', 'b', 7)];
    const result = planSchedule(base({ matches, courtIds: ['k1'], restSlots: 0, sessions }));
    expect(result.unplaced).toEqual([]);
    const offsets = result.assignments.map((slot) => (slot.startMs - START) / MIN);
    // Two 30-minute matches fit each one-hour session; the rest go to day 2 from 13:00.
    expect(offsets.slice(0, 6)).toEqual([0, 30, 180, 210, 1740, 1770]);
  });

  it('plays each category only in the sessions it is given', () => {
    const dayTwo = START + 1440 * MIN;
    const sessions = [
      { startMs: START, endMs: START + 600 * MIN, categoryIds: ['E'] },
      { startMs: dayTwo, endMs: dayTwo + 600 * MIN, categoryIds: ['D'] },
    ];
    const result = planSchedule(base({ matches: [...group('D', 'd'), ...group('E', 'e')], categoryIds: ['D', 'E'], sessions, courtIds: ['k1', 'k2'] }));
    expect(result.unplaced).toEqual([]);
    for (const slot of result.assignments) {
      expect(slot.matchId.startsWith('e-') ? slot.startMs < dayTwo : slot.startMs >= dayTwo).toBe(true);
    }
  });

  it('shares a session between the categories given to it', () => {
    const sessions = [{ startMs: START, endMs: START + 600 * MIN, categoryIds: ['D', 'E'] }];
    const result = planSchedule(base({ matches: [...group('D', 'd'), ...group('E', 'e')], categoryIds: ['D', 'E'], sessions, mode: 'INTERLEAVED' }));
    expect(result.unplaced).toEqual([]);
    expect(result.assignments.slice(0, 2).map((slot) => slot.matchId)).toEqual(['d-m1', 'e-m1']);
  });

  it('leaves what does not fit in the sessions unplaced', () => {
    const result = planSchedule(base({ matches: group('C', 'a'), courtIds: ['k1'], restSlots: 0, sessions: [{ startMs: START, endMs: START + 90 * MIN }] }));
    expect(result.assignments).toHaveLength(3);
    expect(result.unplaced).toHaveLength(3);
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
  describe('holding back the last knockout rounds', () => {
    const knockout = (categoryId: string): PlannableMatch[] => [
      { id: 'qf1', categoryId, matchNumber: 1, phase: 2001, playerIds: ['a', 'b'], roundsFromFinal: 3 },
      { id: 'qf2', categoryId, matchNumber: 2, phase: 2001, playerIds: ['c', 'd'], roundsFromFinal: 3 },
      { id: 'sf1', categoryId, matchNumber: 3, phase: 2002, playerIds: ['e', 'f'], roundsFromFinal: 2 },
      { id: 'fin', categoryId, matchNumber: 4, phase: 2003, playerIds: ['g', 'h'], roundsFromFinal: 1 },
    ];
    const sessions = (holdBack?: number) => [
      { startMs: START, endMs: START + 600 * MIN, ...(holdBack === undefined ? {} : { holdBackFinalRounds: holdBack }) },
      { startMs: START + 24 * 60 * MIN, endMs: START + 34 * 60 * MIN },
    ];
    const dayTwo = START + 24 * 60 * MIN;

    it('moves the semifinal and final to the next session when the first holds two rounds back', () => {
      const result = planSchedule(base({ matches: knockout('C'), sessions: sessions(2) }));
      expect(result.unplaced).toEqual([]);
      const startOf = (id: string) => result.assignments.find((slot) => slot.matchId === id)!.startMs;
      expect(startOf('qf1')).toBeLessThan(dayTwo);
      expect(startOf('qf2')).toBeLessThan(dayTwo);
      expect(startOf('sf1')).toBeGreaterThanOrEqual(dayTwo);
      expect(startOf('fin')).toBeGreaterThanOrEqual(dayTwo);
    });

    it('holds back only the final when asked for one round', () => {
      const result = planSchedule(base({ matches: knockout('C'), sessions: sessions(1) }));
      const startOf = (id: string) => result.assignments.find((slot) => slot.matchId === id)!.startMs;
      expect(startOf('sf1')).toBeLessThan(dayTwo);
      expect(startOf('fin')).toBeGreaterThanOrEqual(dayTwo);
    });

    it('behaves exactly as before when nothing is held back', () => {
      const result = planSchedule(base({ matches: knockout('C'), sessions: sessions() }));
      expect(result.assignments.every((slot) => slot.startMs < dayTwo)).toBe(true);
    });

    it('never holds back group matches or matches without a known round', () => {
      const groupMatches = group('C', 'g');
      const result = planSchedule(base({ matches: groupMatches, sessions: sessions(3) }));
      expect(result.unplaced).toEqual([]);
      expect(result.assignments.every((slot) => slot.startMs < dayTwo)).toBe(true);
    });

    it('leaves a held-back round unplaced when no later session exists', () => {
      const result = planSchedule(base({ matches: knockout('C'), sessions: [sessions(2)[0]!] }));
      expect([...result.unplaced].sort()).toEqual(['fin', 'sf1']);
    });
  });
});
