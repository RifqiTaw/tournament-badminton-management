import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import {
  AssignmentMethod,
  DEFAULT_EXAMPLE_CONFIGURATION,
  DrawMethod,
  GroupSizePolicy,
  TeamStatus,
  computeGroupSizes,
  createSeededRng,
  deriveSeed,
  executeGroupDraw,
  groupName,
  snakeGroupIndex,
  unwrap,
} from '../src/index.js';
import type {
  DrawConfiguration,
  DrawResult,
  GroupStageConfiguration,
  Team,
} from '../src/index.js';
import { team } from './support/builders.js';

const GROUP_STAGE: GroupStageConfiguration = DEFAULT_EXAMPLE_CONFIGURATION.groupStage;
const DRAW: DrawConfiguration = DEFAULT_EXAMPLE_CONFIGURATION.draw;

function sixteenTeams(): Team[] {
  return Array.from({ length: 16 }, (_unused, index) =>
    team(`t${index + 1}`, index < 4 ? { seed: index + 1 } : {}),
  );
}

function allTeamIds(result: DrawResult): string[] {
  return result.groups.flatMap((group) => group.members.map((member) => member.teamId));
}

describe('seeded random number generation', () => {
  it('produces the same sequence for the same seed', () => {
    const a = createSeededRng(12345);
    const b = createSeededRng(12345);
    const sequenceA = Array.from({ length: 20 }, () => a.nextUint32());
    const sequenceB = Array.from({ length: 20 }, () => b.nextUint32());
    expect(sequenceA).toEqual(sequenceB);
  });

  it('produces a different sequence for a different seed', () => {
    const a = Array.from({ length: 20 }, createSeededRng(1).nextUint32);
    const b = Array.from({ length: 20 }, createSeededRng(2).nextUint32);
    expect(a).not.toEqual(b);
  });

  it('keeps floats within [0, 1)', () => {
    const rng = createSeededRng(99);
    for (let index = 0; index < 1000; index += 1) {
      const value = rng.nextFloat();
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });

  it('keeps integers within range', () => {
    const rng = createSeededRng(7);
    for (let index = 0; index < 500; index += 1) {
      const value = rng.nextInt(10);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(10);
    }
  });

  it('shuffles without mutating the input or losing elements', () => {
    const input = [1, 2, 3, 4, 5, 6, 7, 8];
    const frozen = [...input];
    const shuffled = createSeededRng(42).shuffle(input);

    expect(input).toEqual(frozen);
    expect([...shuffled].sort((a, b) => a - b)).toEqual(frozen);
  });

  it('shuffles identically for the same seed', () => {
    const input = ['a', 'b', 'c', 'd', 'e'];
    expect(createSeededRng(5).shuffle(input)).toEqual(createSeededRng(5).shuffle(input));
  });

  it('forks into independent but reproducible generators', () => {
    const parent = createSeededRng(1000);
    expect(parent.fork('stage-1').nextUint32()).toBe(
      createSeededRng(1000).fork('stage-1').nextUint32(),
    );
    expect(parent.fork('stage-1').nextUint32()).not.toBe(parent.fork('stage-2').nextUint32());
  });

  it('derives stable seeds from labels', () => {
    expect(deriveSeed(1, 'a')).toBe(deriveSeed(1, 'a'));
    expect(deriveSeed(1, 'a')).not.toBe(deriveSeed(1, 'b'));
    expect(deriveSeed(1, 'a')).not.toBe(deriveSeed(2, 'a'));
  });
});

describe('group sizing', () => {
  it('splits evenly when the count divides', () => {
    expect(computeGroupSizes(16, 4, GroupSizePolicy.BALANCED_REMAINDER)).toEqual([4, 4, 4, 4]);
  });

  it('gives the remainder to the first groups', () => {
    expect(computeGroupSizes(14, 4, GroupSizePolicy.BALANCED_REMAINDER)).toEqual([4, 4, 3, 3]);
    expect(computeGroupSizes(15, 4, GroupSizePolicy.BALANCED_REMAINDER)).toEqual([4, 4, 4, 3]);
  });

  it('handles three groups of five', () => {
    expect(computeGroupSizes(15, 3, GroupSizePolicy.BALANCED_REMAINDER)).toEqual([5, 5, 5]);
  });
});

describe('group naming', () => {
  it('names groups A, B, C ...', () => {
    expect([0, 1, 2, 3].map(groupName)).toEqual(['A', 'B', 'C', 'D']);
  });

  it('continues past Z', () => {
    expect(groupName(25)).toBe('Z');
    expect(groupName(26)).toBe('AA');
  });
});

describe('snake distribution', () => {
  it('serpentines seeds across groups', () => {
    const indices = Array.from({ length: 12 }, (_unused, index) => snakeGroupIndex(index, 4));
    expect(indices).toEqual([0, 1, 2, 3, 3, 2, 1, 0, 0, 1, 2, 3]);
  });
});

describe('group draw', () => {
  it('is deterministic: the same seed produces the same draw', () => {
    const first = unwrap(
      executeGroupDraw({
        teams: sixteenTeams(),
        groupStage: GROUP_STAGE,
        draw: DRAW,
        rng: createSeededRng(2026),
      }),
    );
    const second = unwrap(
      executeGroupDraw({
        teams: sixteenTeams(),
        groupStage: GROUP_STAGE,
        draw: DRAW,
        rng: createSeededRng(2026),
      }),
    );
    expect(second).toEqual(first);
  });

  it('is replayable many times over', () => {
    const runs = Array.from({ length: 5 }, () =>
      unwrap(
        executeGroupDraw({
          teams: sixteenTeams(),
          groupStage: GROUP_STAGE,
          draw: DRAW,
          rng: createSeededRng(777),
        }),
      ),
    );
    for (const run of runs) expect(run).toEqual(runs[0]);
  });

  it('produces a different but valid draw for a different seed', () => {
    const a = unwrap(
      executeGroupDraw({
        teams: sixteenTeams(),
        groupStage: GROUP_STAGE,
        draw: DRAW,
        rng: createSeededRng(1),
      }),
    );
    const b = unwrap(
      executeGroupDraw({
        teams: sixteenTeams(),
        groupStage: GROUP_STAGE,
        draw: DRAW,
        rng: createSeededRng(999999),
      }),
    );

    expect(allTeamIds(b).sort()).toEqual(allTeamIds(a).sort());
    expect(b.groups.map((g) => g.members.map((m) => m.teamId))).not.toEqual(
      a.groups.map((g) => g.members.map((m) => m.teamId)),
    );
  });

  it('places every team exactly once', () => {
    const result = unwrap(
      executeGroupDraw({
        teams: sixteenTeams(),
        groupStage: GROUP_STAGE,
        draw: DRAW,
        rng: createSeededRng(11),
      }),
    );
    const ids = allTeamIds(result);
    expect(ids).toHaveLength(16);
    expect(new Set(ids).size).toBe(16);
  });

  it('produces the configured group shape', () => {
    const result = unwrap(
      executeGroupDraw({
        teams: sixteenTeams(),
        groupStage: GROUP_STAGE,
        draw: DRAW,
        rng: createSeededRng(11),
      }),
    );
    expect(result.groups).toHaveLength(4);
    for (const group of result.groups) expect(group.members).toHaveLength(4);
    expect(result.groups.map((group) => group.name)).toEqual(['A', 'B', 'C', 'D']);
  });

  it('numbers positions contiguously from 1 in each group', () => {
    const result = unwrap(
      executeGroupDraw({
        teams: sixteenTeams(),
        groupStage: GROUP_STAGE,
        draw: DRAW,
        rng: createSeededRng(3),
      }),
    );
    for (const group of result.groups) {
      expect(group.members.map((member) => member.position)).toEqual([1, 2, 3, 4]);
    }
  });

  it('separates the protected seeds into different groups', () => {
    const result = unwrap(
      executeGroupDraw({
        teams: sixteenTeams(),
        groupStage: GROUP_STAGE,
        draw: DRAW,
        rng: createSeededRng(55),
      }),
    );

    const seededGroups = result.groups
      .map((group, index) => ({
        index,
        seeded: group.members.filter((member) => member.assignmentMethod === AssignmentMethod.SEEDED),
      }))
      .filter((entry) => entry.seeded.length > 0);

    expect(seededGroups).toHaveLength(4);
    for (const entry of seededGroups) expect(entry.seeded).toHaveLength(1);
  });

  it('excludes withdrawn teams from the pool', () => {
    const withWithdrawal = sixteenTeams().map((candidate, index) =>
      index === 15 ? { ...candidate, status: TeamStatus.WITHDRAWN } : candidate,
    );
    const result = unwrap(
      executeGroupDraw({
        teams: withWithdrawal,
        groupStage: GROUP_STAGE,
        draw: DRAW,
        rng: createSeededRng(4),
      }),
    );

    const ids = allTeamIds(result);
    expect(ids).toHaveLength(15);
    expect(ids).not.toContain('t16');
    expect(result.warnings.map((warning) => warning.code)).toContain('UNEQUAL_GROUP_SIZES');
  });

  it('prefers to separate teams from the same club', () => {
    const clubbed = Array.from({ length: 16 }, (_unused, index) =>
      team(`t${index + 1}`, {
        clubName: index < 4 ? 'Garuda' : `Club${index}`,
      }),
    );

    const result = unwrap(
      executeGroupDraw({
        teams: clubbed,
        groupStage: GROUP_STAGE,
        draw: { ...DRAW, useSeeds: false, separateSameClub: true },
        rng: createSeededRng(17),
      }),
    );

    const garudaPerGroup = result.groups.map(
      (group) =>
        group.members.filter((member) => ['t1', 't2', 't3', 't4'].includes(member.teamId)).length,
    );
    expect(Math.max(...garudaPerGroup)).toBe(1);
  });

  it('warns rather than failing when club separation is impossible', () => {
    // Five teams from one club cannot be spread across four groups.
    const clubbed = Array.from({ length: 16 }, (_unused, index) =>
      team(`t${index + 1}`, { clubName: index < 5 ? 'Garuda' : `Club${index}` }),
    );

    const result = unwrap(
      executeGroupDraw({
        teams: clubbed,
        groupStage: GROUP_STAGE,
        draw: { ...DRAW, useSeeds: false, separateSameClub: true },
        rng: createSeededRng(23),
      }),
    );

    expect(allTeamIds(result)).toHaveLength(16);
    expect(result.warnings.some((w) => w.code === 'CLUB_SEPARATION_NOT_SATISFIED')).toBe(true);
  });

  it('rejects a draw with too few teams', () => {
    const result = executeGroupDraw({
      teams: [team('t1'), team('t2'), team('t3')],
      groupStage: GROUP_STAGE,
      draw: DRAW,
      rng: createSeededRng(1),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('INSUFFICIENT_TEAMS');
  });

  describe('manual placement', () => {
    it('honours an explicit placement', () => {
      const placement = new Map<string, number>();
      for (let index = 0; index < 16; index += 1) {
        placement.set(`t${index + 1}`, index % 4);
      }

      const result = unwrap(
        executeGroupDraw({
          teams: sixteenTeams(),
          groupStage: GROUP_STAGE,
          draw: { ...DRAW, method: DrawMethod.MANUAL },
          rng: createSeededRng(1),
          manualPlacement: placement,
        }),
      );

      expect(result.groups[0]?.members.map((m) => m.teamId)).toEqual(['t1', 't5', 't9', 't13']);
      for (const group of result.groups) {
        for (const member of group.members) {
          expect(member.assignmentMethod).toBe(AssignmentMethod.MANUAL);
        }
      }
    });

    it('rejects a placement that omits a team', () => {
      const placement = new Map<string, number>([['t1', 0]]);
      const result = executeGroupDraw({
        teams: sixteenTeams(),
        groupStage: GROUP_STAGE,
        draw: { ...DRAW, method: DrawMethod.MANUAL },
        rng: createSeededRng(1),
        manualPlacement: placement,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('INVALID_DRAW');
    });

    it('rejects a placement naming a group that does not exist', () => {
      const placement = new Map<string, number>();
      for (let index = 0; index < 16; index += 1) placement.set(`t${index + 1}`, 9);

      const result = executeGroupDraw({
        teams: sixteenTeams(),
        groupStage: GROUP_STAGE,
        draw: { ...DRAW, method: DrawMethod.MANUAL },
        rng: createSeededRng(1),
        manualPlacement: placement,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('INVALID_DRAW');
    });
  });

  it('property: any seed yields a complete, non-overlapping draw', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 2 ** 31 }), (seed) => {
        const result = executeGroupDraw({
          teams: sixteenTeams(),
          groupStage: GROUP_STAGE,
          draw: DRAW,
          rng: createSeededRng(seed),
        });
        if (!result.ok) return false;

        const ids = allTeamIds(result.value);
        return ids.length === 16 && new Set(ids).size === 16;
      }),
      { numRuns: 100 },
    );
  });
});
