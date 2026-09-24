import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import {
  AssignmentMethod,
  countRoundRobinFixtures,
  generateGroupFixtures,
  generateRoundRobin,
  unwrap,
} from '../src/index.js';
import type { GroupMembership, PositionFixture } from '../src/index.js';

function pairKey(a: number, b: number): string {
  return a < b ? `${a}-${b}` : `${b}-${a}`;
}

function fixturesFor(teamCount: number, matchesPerOpponent = 1): PositionFixture[] {
  return unwrap(generateRoundRobin(teamCount, { matchesPerOpponent }));
}

describe('round robin generation', () => {
  describe.each([2, 3, 4, 5, 6, 7, 8, 9, 12])('with %i teams', (teamCount) => {
    const fixtures = fixturesFor(teamCount);

    it('produces the expected number of fixtures', () => {
      expect(fixtures).toHaveLength(countRoundRobinFixtures(teamCount, 1));
    });

    it('has every pair meet exactly once', () => {
      const seen = new Map<string, number>();
      for (const fixture of fixtures) {
        const key = pairKey(fixture.homePosition, fixture.awayPosition);
        seen.set(key, (seen.get(key) ?? 0) + 1);
      }

      const expectedPairs = (teamCount * (teamCount - 1)) / 2;
      expect(seen.size).toBe(expectedPairs);
      for (const count of seen.values()) expect(count).toBe(1);
    });

    it('never pairs a position with itself', () => {
      for (const fixture of fixtures) {
        expect(fixture.homePosition).not.toBe(fixture.awayPosition);
      }
    });

    it('never plays a position twice in the same round', () => {
      const byRound = new Map<number, number[]>();
      for (const fixture of fixtures) {
        const bucket = byRound.get(fixture.roundNumber) ?? [];
        bucket.push(fixture.homePosition, fixture.awayPosition);
        byRound.set(fixture.roundNumber, bucket);
      }
      for (const positions of byRound.values()) {
        expect(new Set(positions).size).toBe(positions.length);
      }
    });

    it('only uses positions within range', () => {
      for (const fixture of fixtures) {
        expect(fixture.homePosition).toBeGreaterThanOrEqual(1);
        expect(fixture.homePosition).toBeLessThanOrEqual(teamCount);
        expect(fixture.awayPosition).toBeGreaterThanOrEqual(1);
        expect(fixture.awayPosition).toBeLessThanOrEqual(teamCount);
      }
    });

    it('gives every position the same number of fixtures', () => {
      const appearances = new Map<number, number>();
      for (const fixture of fixtures) {
        appearances.set(fixture.homePosition, (appearances.get(fixture.homePosition) ?? 0) + 1);
        appearances.set(fixture.awayPosition, (appearances.get(fixture.awayPosition) ?? 0) + 1);
      }
      for (let position = 1; position <= teamCount; position += 1) {
        expect(appearances.get(position)).toBe(teamCount - 1);
      }
    });

    it('is deterministic', () => {
      expect(fixturesFor(teamCount)).toEqual(fixtures);
    });
  });

  it('matches the documented 4-team schedule', () => {
    // tournament-rules.md §6.1 worked example.
    const fixtures = fixturesFor(4);
    const byRound = (round: number): string[] =>
      fixtures
        .filter((fixture) => fixture.roundNumber === round)
        .map((fixture) => `${fixture.homePosition}v${fixture.awayPosition}`);

    expect(byRound(1)).toEqual(['1v4', '2v3']);
    expect(byRound(2)).toEqual(['1v3', '4v2']);
    expect(byRound(3)).toEqual(['1v2', '3v4']);
  });

  it('produces a single fixture for 2 teams', () => {
    const fixtures = fixturesFor(2);
    expect(fixtures).toHaveLength(1);
    expect(fixtures[0]).toMatchObject({ roundNumber: 1, homePosition: 1, awayPosition: 2 });
  });

  describe('odd team counts', () => {
    it('rests exactly one position per round with 5 teams', () => {
      const fixtures = fixturesFor(5);
      // 5 rounds, each with 2 fixtures: one position rests each round.
      const rounds = new Set(fixtures.map((fixture) => fixture.roundNumber));
      expect(rounds.size).toBe(5);

      for (const round of rounds) {
        const inRound = fixtures.filter((fixture) => fixture.roundNumber === round);
        expect(inRound).toHaveLength(2);
        const playing = new Set(inRound.flatMap((f) => [f.homePosition, f.awayPosition]));
        expect(playing.size).toBe(4);
      }
    });

    it('never emits the virtual bye as a real position', () => {
      for (const teamCount of [3, 5, 7, 9]) {
        for (const fixture of fixturesFor(teamCount)) {
          expect(fixture.homePosition).toBeGreaterThan(0);
          expect(fixture.awayPosition).toBeGreaterThan(0);
        }
      }
    });
  });

  describe('matchesPerOpponent', () => {
    it('doubles the fixture list and swaps sides on the second cycle', () => {
      const single = fixturesFor(4, 1);
      const double = fixturesFor(4, 2);

      expect(double).toHaveLength(12);
      expect(double.slice(0, 6)).toEqual(single);

      // Every pair meets exactly twice, once on each side.
      const sides = new Map<string, Set<string>>();
      for (const fixture of double) {
        const key = pairKey(fixture.homePosition, fixture.awayPosition);
        const bucket = sides.get(key) ?? new Set<string>();
        bucket.add(`${fixture.homePosition}>${fixture.awayPosition}`);
        sides.set(key, bucket);
      }
      for (const bucket of sides.values()) expect(bucket.size).toBe(2);
    });

    it('continues round numbering across cycles', () => {
      const double = fixturesFor(4, 2);
      expect(Math.max(...double.map((f) => f.roundNumber))).toBe(6);
    });
  });

  describe('input validation', () => {
    it('rejects fewer than two teams', () => {
      const result = generateRoundRobin(1, { matchesPerOpponent: 1 });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('INSUFFICIENT_TEAMS');
    });

    it('rejects a non-positive matchesPerOpponent', () => {
      const result = generateRoundRobin(4, { matchesPerOpponent: 0 });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('INVALID_CONFIGURATION');
    });
  });

  it('property: every pair meets exactly matchesPerOpponent times', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 16 }),
        fc.integer({ min: 1, max: 3 }),
        (teamCount, matchesPerOpponent) => {
          const fixtures = fixturesFor(teamCount, matchesPerOpponent);
          const counts = new Map<string, number>();
          for (const fixture of fixtures) {
            const key = pairKey(fixture.homePosition, fixture.awayPosition);
            counts.set(key, (counts.get(key) ?? 0) + 1);
          }
          if (counts.size !== (teamCount * (teamCount - 1)) / 2) return false;
          return [...counts.values()].every((count) => count === matchesPerOpponent);
        },
      ),
    );
  });
});

describe('mapping fixtures onto teams', () => {
  const memberships: GroupMembership[] = ['t1', 't2', 't3', 't4'].map((teamId, index) => ({
    groupId: 'group-a',
    teamId,
    position: index + 1,
    assignmentMethod: AssignmentMethod.RANDOM,
  }));

  it('maps positions to the team at that position', () => {
    const fixtures = unwrap(
      generateGroupFixtures('group-a', memberships, { matchesPerOpponent: 1 }),
    );
    expect(fixtures).toHaveLength(6);
    expect(fixtures[0]).toMatchObject({
      groupId: 'group-a',
      roundNumber: 1,
      homeTeamId: 't1',
      awayTeamId: 't4',
    });
  });

  it('is driven by position, not by the order memberships are supplied in', () => {
    const shuffled = [...memberships].reverse();
    const fromShuffled = unwrap(
      generateGroupFixtures('group-a', shuffled, { matchesPerOpponent: 1 }),
    );
    const fromOrdered = unwrap(
      generateGroupFixtures('group-a', memberships, { matchesPerOpponent: 1 }),
    );
    expect(fromShuffled).toEqual(fromOrdered);
  });

  it('reports a gap in positions rather than guessing', () => {
    const gapped: GroupMembership[] = [
      { groupId: 'group-a', teamId: 't1', position: 1, assignmentMethod: AssignmentMethod.RANDOM },
      { groupId: 'group-a', teamId: 't2', position: 2, assignmentMethod: AssignmentMethod.RANDOM },
      { groupId: 'group-a', teamId: 't3', position: 4, assignmentMethod: AssignmentMethod.RANDOM },
    ];
    const result = generateGroupFixtures('group-a', gapped, { matchesPerOpponent: 1 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('NOT_FOUND');
  });
});
