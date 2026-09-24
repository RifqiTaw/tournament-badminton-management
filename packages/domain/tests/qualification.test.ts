import { describe, expect, it } from 'vitest';

import {
  MatchStatus,
  TeamStatus,
  TieBreakerId,
  computeStandings,
  resolveQualifiers,
  unwrap,
} from '../src/index.js';
import type {
  Match,
  QualificationConfiguration,
  StandingsTable,
  Team,
} from '../src/index.js';
import {
  DEFAULT_STANDINGS,
  completedMatch,
  scheduledMatch,
  set,
  team,
} from './support/builders.js';

function qualification(
  overrides: Partial<QualificationConfiguration> = {},
): QualificationConfiguration {
  return {
    topNPerGroup: 2,
    includeBestThirds: false,
    bestThirdCount: 0,
    bestThirdComparison: [
      TieBreakerId.WINS,
      TieBreakerId.SET_DIFFERENCE,
      TieBreakerId.POINT_DIFFERENCE,
    ],
    normaliseAcrossUnequalGroups: true,
    ...overrides,
  };
}

/**
 * Builds a group table where the given teams finish in the listed order, each
 * beating everyone below it. `strength` widens the winning margin so that
 * cross-group comparison has something to work with.
 */
function groupTable(
  groupId: string,
  orderedTeamIds: readonly string[],
  strength = 0,
  teamOverrides: ReadonlyMap<string, Partial<Team>> = new Map(),
): StandingsTable {
  const groupTeams = orderedTeamIds.map((id) => team(id, teamOverrides.get(id) ?? {}));
  const matches: Match[] = [];

  for (let i = 0; i < orderedTeamIds.length; i += 1) {
    for (let j = i + 1; j < orderedTeamIds.length; j += 1) {
      const winner = orderedTeamIds[i] as string;
      const loser = orderedTeamIds[j] as string;
      const margin = Math.min(19, 5 + strength + (j - i));
      matches.push(
        completedMatch(winner, loser, [set(1, 21, 21 - margin), set(2, 21, 21 - margin)], {
          id: `${groupId}-${winner}-${loser}`,
          groupId,
        }),
      );
    }
  }

  return computeStandings({
    groupId,
    teams: groupTeams,
    matches,
    standingsRules: DEFAULT_STANDINGS,
    topNPerGroup: 2,
  });
}

describe('qualification', () => {
  describe('top N per group', () => {
    it('takes the top 2 from each of four groups, winners first', () => {
      const tables = [
        groupTable('A', ['a1', 'a2', 'a3', 'a4'], 8),
        groupTable('B', ['b1', 'b2', 'b3', 'b4'], 6),
        groupTable('C', ['c1', 'c2', 'c3', 'c4'], 4),
        groupTable('D', ['d1', 'd2', 'd3', 'd4'], 2),
      ];

      const result = unwrap(resolveQualifiers({ tables, qualification: qualification() }));

      expect(result.qualifiers).toHaveLength(8);
      // All group winners precede all runners-up.
      expect(result.qualifiers.slice(0, 4).every((q) => q.groupRank === 1)).toBe(true);
      expect(result.qualifiers.slice(4).every((q) => q.groupRank === 2)).toBe(true);
      expect(result.qualifiers.map((q) => q.seed)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    });

    it('orders same-rank qualifiers by cross-group strength', () => {
      const tables = [
        groupTable('A', ['a1', 'a2', 'a3', 'a4'], 2),
        groupTable('B', ['b1', 'b2', 'b3', 'b4'], 12),
      ];
      const result = unwrap(resolveQualifiers({ tables, qualification: qualification() }));

      // B's winner has the stronger record, so it takes seed 1.
      expect(result.qualifiers[0]?.teamId).toBe('b1');
      expect(result.qualifiers[1]?.teamId).toBe('a1');
    });

    it('takes only the winner when topNPerGroup is 1', () => {
      const tables = [
        groupTable('A', ['a1', 'a2', 'a3'], 6),
        groupTable('B', ['b1', 'b2', 'b3'], 4),
      ];
      const result = unwrap(
        resolveQualifiers({ tables, qualification: qualification({ topNPerGroup: 1 }) }),
      );

      expect(result.qualifiers.map((q) => q.teamId)).toEqual(['a1', 'b1']);
      expect(result.qualifiers.every((q) => q.groupRank === 1)).toBe(true);
    });

    it('takes three per group when configured', () => {
      const tables = [
        groupTable('A', ['a1', 'a2', 'a3', 'a4'], 6),
        groupTable('B', ['b1', 'b2', 'b3', 'b4'], 4),
      ];
      const result = unwrap(
        resolveQualifiers({ tables, qualification: qualification({ topNPerGroup: 3 }) }),
      );
      expect(result.qualifiers).toHaveLength(6);
      expect(result.qualifiers.map((q) => q.groupRank)).toEqual([1, 1, 2, 2, 3, 3]);
    });
  });

  describe('best teams below the cut-off', () => {
    it('adds the single best runner-up when topNPerGroup is 1', () => {
      const tables = [
        groupTable('A', ['a1', 'a2', 'a3', 'a4', 'a5'], 10),
        groupTable('B', ['b1', 'b2', 'b3', 'b4', 'b5'], 6),
        groupTable('C', ['c1', 'c2', 'c3', 'c4', 'c5'], 2),
      ];

      const result = unwrap(
        resolveQualifiers({
          tables,
          qualification: qualification({
            topNPerGroup: 1,
            includeBestThirds: true,
            bestThirdCount: 1,
          }),
        }),
      );

      expect(result.qualifiers).toHaveLength(4);
      expect(result.qualifiers.filter((q) => q.viaBestThird)).toHaveLength(1);
      // The extra qualifier comes from rank 2, and it is the strongest such team.
      const extra = result.qualifiers.find((q) => q.viaBestThird);
      expect(extra?.groupRank).toBe(2);
      expect(extra?.teamId).toBe('a2');
    });

    it('adds the best third-placed teams when topNPerGroup is 2', () => {
      const tables = [
        groupTable('A', ['a1', 'a2', 'a3', 'a4'], 10),
        groupTable('B', ['b1', 'b2', 'b3', 'b4'], 2),
      ];
      const result = unwrap(
        resolveQualifiers({
          tables,
          qualification: qualification({ includeBestThirds: true, bestThirdCount: 1 }),
        }),
      );

      expect(result.qualifiers).toHaveLength(5);
      expect(result.qualifiers.at(-1)?.groupRank).toBe(3);
    });

    it('refuses when there are not enough teams at that rank', () => {
      const tables = [groupTable('A', ['a1', 'a2'], 4)];
      const result = resolveQualifiers({
        tables,
        qualification: qualification({
          topNPerGroup: 1,
          includeBestThirds: true,
          bestThirdCount: 3,
        }),
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('INVALID_QUALIFICATION');
    });

    it('blocks when a cross-group tie straddles the best-third cut', () => {
      // Two identical groups: the rank-2 teams are indistinguishable, but only one
      // place is available.
      const tables = [
        groupTable('A', ['a1', 'a2', 'a3'], 5),
        groupTable('B', ['b1', 'b2', 'b3'], 5),
      ];
      const result = resolveQualifiers({
        tables,
        qualification: qualification({
          topNPerGroup: 1,
          includeBestThirds: true,
          bestThirdCount: 1,
        }),
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('UNRESOLVED_TIE_BLOCKS_QUALIFICATION');
        expect(result.error.details?.['teamIds']).toEqual(['a2', 'b2']);
      }
    });
  });

  describe('blocking conditions', () => {
    it('refuses while a group still has unplayed matches', () => {
      const incomplete = computeStandings({
        groupId: 'A',
        teams: [team('a'), team('b')],
        matches: [scheduledMatch('a', 'b', { groupId: 'A' })],
        standingsRules: DEFAULT_STANDINGS,
        topNPerGroup: 1,
      });

      const result = resolveQualifiers({
        tables: [incomplete],
        qualification: qualification({ topNPerGroup: 1 }),
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('STAGE_NOT_COMPLETE');
    });

    it('refuses when an unresolved tie straddles a group cut-off', () => {
      // Two teams with identical records and only one qualifying place.
      const tied = computeStandings({
        groupId: 'A',
        teams: [team('a'), team('b'), team('c'), team('d')],
        matches: [
          completedMatch('a', 'c', [set(1, 21, 15), set(2, 21, 15)], { groupId: 'A' }),
          completedMatch('b', 'd', [set(1, 21, 15), set(2, 21, 15)], { groupId: 'A' }),
        ],
        standingsRules: { ...DEFAULT_STANDINGS, tieBreakers: [TieBreakerId.SET_DIFFERENCE] },
        topNPerGroup: 1,
      });

      const result = resolveQualifiers({
        tables: [tied],
        qualification: qualification({ topNPerGroup: 1 }),
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('UNRESOLVED_TIE_BLOCKS_QUALIFICATION');
        expect(result.error.details?.['groupId']).toBe('A');
      }
    });

    it('does not refuse for a tie that does not affect who qualifies', () => {
      const tied = computeStandings({
        groupId: 'A',
        teams: [team('a'), team('b'), team('c'), team('d')],
        matches: [
          completedMatch('a', 'c', [set(1, 21, 15), set(2, 21, 15)], { groupId: 'A' }),
          completedMatch('b', 'd', [set(1, 21, 15), set(2, 21, 15)], { groupId: 'A' }),
        ],
        standingsRules: { ...DEFAULT_STANDINGS, tieBreakers: [TieBreakerId.SET_DIFFERENCE] },
        topNPerGroup: 2,
      });

      const result = resolveQualifiers({
        tables: [tied],
        qualification: qualification({ topNPerGroup: 2 }),
      });
      expect(result.ok).toBe(true);
    });

    it('refuses when fewer than two teams qualify', () => {
      const tables = [groupTable('A', ['a1', 'a2'], 4)];
      const result = resolveQualifiers({
        tables,
        qualification: qualification({ topNPerGroup: 1 }),
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('INSUFFICIENT_QUALIFIERS');
    });

    it('refuses when no tables are supplied', () => {
      const result = resolveQualifiers({ tables: [], qualification: qualification() });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('INVALID_QUALIFICATION');
    });
  });

  describe('ineligible teams', () => {
    it('skips a withdrawn team even when its record would qualify it', () => {
      const withdrawnLeader = new Map([['a1', { status: TeamStatus.WITHDRAWN }]]);
      const tables = [
        groupTable('A', ['a1', 'a2', 'a3'], 8, withdrawnLeader),
        groupTable('B', ['b1', 'b2', 'b3'], 4),
      ];

      const result = unwrap(
        resolveQualifiers({ tables, qualification: qualification({ topNPerGroup: 1 }) }),
      );

      expect(result.qualifiers.map((q) => q.teamId)).not.toContain('a1');
      expect(result.qualifiers.map((q) => q.teamId)).toContain('b1');
    });
  });

  describe('unequal group sizes', () => {
    it('normalises cross-group metrics to per-match averages', () => {
      // A five-team group plays more matches, so raw totals would favour it unfairly.
      const tables = [
        groupTable('A', ['a1', 'a2', 'a3', 'a4', 'a5'], 2),
        groupTable('B', ['b1', 'b2', 'b3'], 12),
      ];

      const result = unwrap(
        resolveQualifiers({ tables, qualification: qualification({ topNPerGroup: 1 }) }),
      );

      // B's winner has the better per-match record despite playing fewer matches.
      expect(result.qualifiers[0]?.teamId).toBe('b1');
    });

    it('can be told not to normalise', () => {
      const tables = [
        groupTable('A', ['a1', 'a2', 'a3', 'a4', 'a5'], 2),
        groupTable('B', ['b1', 'b2', 'b3'], 12),
      ];

      const result = unwrap(
        resolveQualifiers({
          tables,
          qualification: qualification({
            topNPerGroup: 1,
            normaliseAcrossUnequalGroups: false,
          }),
        }),
      );

      // Without normalisation the five-team group's winner has more raw wins.
      expect(result.qualifiers[0]?.teamId).toBe('a1');
    });
  });

  it('warns but does not block when seed order alone is tied', () => {
    const tables = [
      groupTable('A', ['a1', 'a2', 'a3'], 5),
      groupTable('B', ['b1', 'b2', 'b3'], 5),
    ];
    const result = unwrap(
      resolveQualifiers({ tables, qualification: qualification({ topNPerGroup: 2 }) }),
    );

    expect(result.qualifiers).toHaveLength(4);
    expect(result.warnings.some((warning) => warning.code === 'SEED_ORDER_TIE')).toBe(true);
    // Order falls back to group order, deterministically.
    expect(result.qualifiers.map((q) => q.teamId)).toEqual(['a1', 'b1', 'a2', 'b2']);
  });

  it('is deterministic across repeated runs', () => {
    const build = () => [
      groupTable('A', ['a1', 'a2', 'a3', 'a4'], 8),
      groupTable('B', ['b1', 'b2', 'b3', 'b4'], 6),
    ];
    const first = unwrap(resolveQualifiers({ tables: build(), qualification: qualification() }));
    const second = unwrap(resolveQualifiers({ tables: build(), qualification: qualification() }));
    expect(second).toEqual(first);
  });

  it('treats a cancelled match as terminal for completeness', () => {
    // b and c never met, so they end level; with only the winner advancing that tie
    // sits below the cut-off and does not block.
    const table = computeStandings({
      groupId: 'A',
      teams: [team('a'), team('b'), team('c')],
      matches: [
        completedMatch('a', 'b', [set(1, 21, 15), set(2, 21, 15)], { groupId: 'A' }),
        completedMatch('a', 'c', [set(1, 21, 15), set(2, 21, 15)], { groupId: 'A' }),
        { ...scheduledMatch('b', 'c', { groupId: 'A' }), status: MatchStatus.CANCELLED },
      ],
      standingsRules: DEFAULT_STANDINGS,
      topNPerGroup: 1,
    });

    expect(table.isComplete).toBe(true);

    const other = groupTable('B', ['b1', 'b2'], 4);
    const result = resolveQualifiers({
      tables: [table, other],
      qualification: qualification({ topNPerGroup: 1 }),
    });
    expect(result.ok).toBe(true);
  });
});
