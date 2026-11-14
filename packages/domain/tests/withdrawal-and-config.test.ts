import { describe, expect, it } from 'vitest';

import {
  BracketSizePolicy,
  DEFAULT_EXAMPLE_CONFIGURATION,
  GroupSizePolicy,
  MatchStatus,
  TeamStatus,
  TieBreakerId,
  TournamentFormat,
  WalkoverPolicy,
  WithdrawalPolicy,
  computeStandings,
  planWithdrawal,
  unwrap,
  validateAgainstTeamCount,
  validateStructure,
} from '../src/index.js';
import type { TournamentConfiguration } from '../src/index.js';
import {
  DEFAULT_STANDINGS,
  completedMatch,
  scheduledMatch,
  set,
  team,
  teams,
} from './support/builders.js';

function config(overrides: Partial<TournamentConfiguration> = {}): TournamentConfiguration {
  return { ...DEFAULT_EXAMPLE_CONFIGURATION, ...overrides };
}

describe('team withdrawal', () => {
  it('turns remaining fixtures into walkovers and leaves played results alone', () => {
    const withdrawing = team('c');
    const matches = [
      completedMatch('a', 'c', [set(1, 21, 15), set(2, 21, 15)], { id: 'played' }),
      scheduledMatch('c', 'b', { id: 'upcoming-1' }),
      scheduledMatch('c', 'd', { id: 'upcoming-2' }),
    ];

    const plan = unwrap(
      planWithdrawal({
        team: withdrawing,
        matches,
        policy: WithdrawalPolicy.KEEP_PLAYED_RESULTS,
      }),
    );

    expect(plan.team.status).toBe(TeamStatus.WITHDRAWN);
    expect(plan.matchesLeftUnchanged).toEqual(['played']);
    expect(plan.matchesToWalkover).toEqual([
      { matchId: 'upcoming-1', walkoverAgainstTeamId: 'c', winnerTeamId: 'b' },
      { matchId: 'upcoming-2', walkoverAgainstTeamId: 'c', winnerTeamId: 'd' },
    ]);
  });

  it('warns when the team had already played', () => {
    const plan = unwrap(
      planWithdrawal({
        team: team('c'),
        matches: [completedMatch('a', 'c', [set(1, 21, 15), set(2, 21, 15)], { id: 'played' })],
        policy: WithdrawalPolicy.KEEP_PLAYED_RESULTS,
      }),
    );
    expect(plan.warnings.map((warning) => warning.code)).toContain('TEAM_HAD_PLAYED_MATCHES');
  });

  it('awards every fixture as a walkover when the team has not played yet', () => {
    const plan = unwrap(
      planWithdrawal({
        team: team('c'),
        matches: [scheduledMatch('c', 'a', { id: 'm1' }), scheduledMatch('b', 'c', { id: 'm2' })],
        policy: WithdrawalPolicy.KEEP_PLAYED_RESULTS,
      }),
    );

    expect(plan.matchesToWalkover).toHaveLength(2);
    expect(plan.matchesToWalkover.map((entry) => entry.winnerTeamId)).toEqual(['a', 'b']);
    expect(plan.warnings).toHaveLength(0);
  });

  it('ignores matches the team is not involved in', () => {
    const plan = unwrap(
      planWithdrawal({
        team: team('c'),
        matches: [scheduledMatch('a', 'b', { id: 'other' })],
        policy: WithdrawalPolicy.KEEP_PLAYED_RESULTS,
      }),
    );
    expect(plan.matchesToWalkover).toHaveLength(0);
    expect(plan.matchesLeftUnchanged).toHaveLength(0);
  });

  it('leaves an unresolved knockout fixture alone', () => {
    const unresolved = { ...scheduledMatch('c', 'x', { id: 'ko' }), awayTeamId: null };
    const plan = unwrap(
      planWithdrawal({
        team: team('c'),
        matches: [unresolved],
        policy: WithdrawalPolicy.KEEP_PLAYED_RESULTS,
      }),
    );
    expect(plan.matchesToWalkover).toHaveLength(0);
    expect(plan.matchesLeftUnchanged).toEqual(['ko']);
  });

  it('warns when a group becomes unviable', () => {
    const plan = unwrap(
      planWithdrawal({
        team: team('c'),
        matches: [],
        policy: WithdrawalPolicy.KEEP_PLAYED_RESULTS,
        remainingActiveByGroup: new Map([['group-a', 2]]),
      }),
    );
    expect(plan.warnings.map((warning) => warning.code)).toContain('GROUP_NO_LONGER_VIABLE');
  });

  it('refuses to withdraw a team twice', () => {
    const result = planWithdrawal({
      team: team('c', { status: TeamStatus.WITHDRAWN }),
      matches: [],
      policy: WithdrawalPolicy.KEEP_PLAYED_RESULTS,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('INVALID_TEAM_STATE');
  });

  it('reports VOID_ALL_RESULTS as not implemented rather than doing it wrong', () => {
    const result = planWithdrawal({
      team: team('c'),
      matches: [],
      policy: WithdrawalPolicy.VOID_ALL_RESULTS,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('UNSUPPORTED_STRATEGY');
  });

  it('leaves the withdrawn team in the standings, ineligible to qualify', () => {
    const table = computeStandings({
      groupId: 'A',
      teams: [team('a'), team('b'), team('c', { status: TeamStatus.WITHDRAWN })],
      matches: [
        completedMatch('a', 'c', [set(1, 21, 15), set(2, 21, 15)]),
        completedMatch('a', 'b', [set(1, 21, 15), set(2, 21, 15)]),
        {
          ...scheduledMatch('b', 'c'),
          status: MatchStatus.COMPLETED,
          resultType: 'WALKOVER' as const,
          winnerTeamId: 'b',
          walkoverAgainstTeamId: 'c',
        },
      ],
      standingsRules: DEFAULT_STANDINGS,
      topNPerGroup: 2,
    });

    const row = table.rows.find((candidate) => candidate.teamId === 'c');
    expect(row?.teamStatus).toBe(TeamStatus.WITHDRAWN);
    expect(row?.qualificationStatus).toBe('ELIMINATED');
    // Its completed loss still counts, which is what KEEP_PLAYED_RESULTS means.
    expect(row?.played).toBe(2);
  });
});

describe('configuration validation', () => {
  describe('structural checks', () => {
    it('accepts the default example configuration', () => {
      expect(validateStructure(DEFAULT_EXAMPLE_CONFIGURATION).ok).toBe(true);
    });

    it('rejects an even bestOf', () => {
      const result = validateStructure(
        config({ scoring: { ...DEFAULT_EXAMPLE_CONFIGURATION.scoring, bestOf: 2 } }),
      );
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('INVALID_CONFIGURATION');
    });

    it('rejects a cap below the target', () => {
      const result = validateStructure(
        config({
          scoring: { ...DEFAULT_EXAMPLE_CONFIGURATION.scoring, pointsToWin: 21, maxPoints: 15 },
        }),
      );
      expect(result.ok).toBe(false);
    });

    it('accepts a null cap', () => {
      const result = validateStructure(
        config({ scoring: { ...DEFAULT_EXAMPLE_CONFIGURATION.scoring, maxPoints: null } }),
      );
      expect(result.ok).toBe(true);
    });

    it('rejects an empty tie breaker list', () => {
      const result = validateStructure(
        config({ standings: { ...DEFAULT_EXAMPLE_CONFIGURATION.standings, tieBreakers: [] } }),
      );
      expect(result.ok).toBe(false);
    });

    it('rejects duplicate tie breakers', () => {
      const result = validateStructure(
        config({
          standings: {
            ...DEFAULT_EXAMPLE_CONFIGURATION.standings,
            tieBreakers: [TieBreakerId.WINS, TieBreakerId.WINS],
          },
        }),
      );
      expect(result.ok).toBe(false);
    });

    it('rejects topNPerGroup larger than the group', () => {
      const result = validateStructure(
        config({
          qualification: { ...DEFAULT_EXAMPLE_CONFIGURATION.qualification, topNPerGroup: 9 },
        }),
      );
      expect(result.ok).toBe(false);
    });

    it('rejects head-to-head as a cross-group metric', () => {
      const result = validateStructure(
        config({
          qualification: {
            ...DEFAULT_EXAMPLE_CONFIGURATION.qualification,
            bestThirdComparison: [TieBreakerId.HEAD_TO_HEAD],
          },
        }),
      );
      expect(result.ok).toBe(false);
    });

    it('rejects contradictory walkover settings', () => {
      const result = validateStructure(
        config({
          scoring: {
            ...DEFAULT_EXAMPLE_CONFIGURATION.scoring,
            walkoverPolicy: WalkoverPolicy.CREDIT_FULL_SCORE,
          },
          standings: { ...DEFAULT_EXAMPLE_CONFIGURATION.standings, countWalkoverPoints: false },
        }),
      );
      expect(result.ok).toBe(false);
    });

    it('rejects a single-elimination configuration that also enables groups', () => {
      const result = validateStructure(
        config({ format: TournamentFormat.SINGLE_ELIMINATION }),
      );
      expect(result.ok).toBe(false);
    });

    it('accepts a coherent single-elimination configuration', () => {
      const result = validateStructure(
        config({
          format: TournamentFormat.SINGLE_ELIMINATION,
          groupStage: { ...DEFAULT_EXAMPLE_CONFIGURATION.groupStage, enabled: false },
        }),
      );
      expect(result.ok).toBe(true);
    });

    it('rejects the reserved PRELIMINARY_ROUND policy', () => {
      const result = validateStructure(
        config({
          knockout: {
            ...DEFAULT_EXAMPLE_CONFIGURATION.knockout,
            bracketSizePolicy: BracketSizePolicy.PRELIMINARY_ROUND,
          },
        }),
      );
      expect(result.ok).toBe(false);
    });

    it('rejects bestThirdCount without includeBestThirds', () => {
      const result = validateStructure(
        config({
          qualification: {
            ...DEFAULT_EXAMPLE_CONFIGURATION.qualification,
            includeBestThirds: false,
            bestThirdCount: 2,
          },
        }),
      );
      expect(result.ok).toBe(false);
    });
  });

  describe('knockout round scoring overrides (Phase 12.1)', () => {
    it('accepts an empty override list (no override means existing behaviour)', () => {
      expect(validateStructure(DEFAULT_EXAMPLE_CONFIGURATION).ok).toBe(true);
    });

    it('accepts one partial override (only pointsToWin changed)', () => {
      const result = validateStructure(
        config({
          knockout: {
            ...DEFAULT_EXAMPLE_CONFIGURATION.knockout,
            roundOverrides: [{ roundNumber: 1, pointsToWin: 30 }],
          },
        }),
      );
      expect(result.ok).toBe(true);
    });

    it('accepts different rules across multiple rounds', () => {
      const result = validateStructure(
        config({
          knockout: {
            ...DEFAULT_EXAMPLE_CONFIGURATION.knockout,
            roundOverrides: [
              { roundNumber: 1, pointsToWin: 30 },
              { roundNumber: 2, pointsToWin: 30 },
              { roundNumber: 3, pointsToWin: 42, maxPoints: null },
            ],
          },
        }),
      );
      expect(result.ok).toBe(true);
    });

    it('rejects a cap below the overridden target even when the default cap is fine', () => {
      // Default maxPoints (30) would be below an overridden pointsToWin of 42 — the
      // *effective*, resolved configuration must be validated, not the raw override.
      const result = validateStructure(
        config({
          knockout: {
            ...DEFAULT_EXAMPLE_CONFIGURATION.knockout,
            roundOverrides: [{ roundNumber: 3, pointsToWin: 42 }],
          },
        }),
      );
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('INVALID_CONFIGURATION');
    });

    it('rejects an even overridden bestOf', () => {
      const result = validateStructure(
        config({
          knockout: {
            ...DEFAULT_EXAMPLE_CONFIGURATION.knockout,
            roundOverrides: [{ roundNumber: 3, bestOf: 4 }],
          },
        }),
      );
      expect(result.ok).toBe(false);
    });

    it('rejects a non-positive round number', () => {
      const result = validateStructure(
        config({
          knockout: {
            ...DEFAULT_EXAMPLE_CONFIGURATION.knockout,
            roundOverrides: [{ roundNumber: 0, pointsToWin: 30 }],
          },
        }),
      );
      expect(result.ok).toBe(false);
    });

    it('rejects two overrides for the same round', () => {
      const result = validateStructure(
        config({
          knockout: {
            ...DEFAULT_EXAMPLE_CONFIGURATION.knockout,
            roundOverrides: [
              { roundNumber: 2, pointsToWin: 30 },
              { roundNumber: 2, pointsToWin: 42 },
            ],
          },
        }),
      );
      expect(result.ok).toBe(false);
    });
  });

  describe('contextual checks against a team count', () => {
    it('produces the plan for the default example', () => {
      const plan = unwrap(validateAgainstTeamCount(DEFAULT_EXAMPLE_CONFIGURATION, 16));

      expect(plan.groupSizes).toEqual([4, 4, 4, 4]);
      expect(plan.totalQualifiers).toBe(8);
      expect(plan.bracketSize).toBe(8);
      expect(plan.byeCount).toBe(0);
      expect(plan.matchesPerGroup).toEqual([6, 6, 6, 6]);
      expect(plan.totalGroupMatches).toBe(24);
      expect(plan.totalKnockoutMatches).toBe(7);
    });

    it('produces the plan for a three-group configuration', () => {
      const alternative = config({
        groupStage: {
          ...DEFAULT_EXAMPLE_CONFIGURATION.groupStage,
          groupCount: 3,
          teamsPerGroup: 5,
        },
        qualification: {
          ...DEFAULT_EXAMPLE_CONFIGURATION.qualification,
          topNPerGroup: 1,
          includeBestThirds: true,
          bestThirdCount: 1,
        },
      });

      const plan = unwrap(validateAgainstTeamCount(alternative, 15));
      expect(plan.groupSizes).toEqual([5, 5, 5]);
      expect(plan.totalQualifiers).toBe(4);
      expect(plan.bracketSize).toBe(4);
      expect(plan.byeCount).toBe(0);
      expect(plan.totalGroupMatches).toBe(30);
      expect(plan.totalKnockoutMatches).toBe(3);
    });

    it('reports byes when the qualifier count is not a power of two', () => {
      const alternative = config({
        groupStage: {
          ...DEFAULT_EXAMPLE_CONFIGURATION.groupStage,
          groupCount: 3,
          teamsPerGroup: 5,
        },
        qualification: { ...DEFAULT_EXAMPLE_CONFIGURATION.qualification, topNPerGroup: 1 },
      });

      const plan = unwrap(validateAgainstTeamCount(alternative, 15));
      expect(plan.totalQualifiers).toBe(3);
      expect(plan.bracketSize).toBe(4);
      expect(plan.byeCount).toBe(1);
    });

    it('rejects more teams than the groups can hold', () => {
      const result = validateAgainstTeamCount(DEFAULT_EXAMPLE_CONFIGURATION, 20);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('INVALID_CONFIGURATION');
    });

    it('allows an uneven split under BALANCED_REMAINDER', () => {
      const plan = unwrap(validateAgainstTeamCount(DEFAULT_EXAMPLE_CONFIGURATION, 14));
      expect(plan.groupSizes).toEqual([4, 4, 3, 3]);
      expect(plan.matchesPerGroup).toEqual([6, 6, 3, 3]);
    });

    it('plans 16 groups of mixed 4s and 3s with the top 2 of each advancing', () => {
      const sixteenGroups = config({
        groupStage: { ...DEFAULT_EXAMPLE_CONFIGURATION.groupStage, groupCount: 16, teamsPerGroup: 4 },
        qualification: { ...DEFAULT_EXAMPLE_CONFIGURATION.qualification, topNPerGroup: 2, includeBestThirds: false, bestThirdCount: 0 },
      });
      const plan = unwrap(validateAgainstTeamCount(sixteenGroups, 56));
      expect(plan.groupSizes).toEqual([...Array(8).fill(4), ...Array(8).fill(3)]);
      expect(plan.totalQualifiers).toBe(32);
      expect(plan.bracketSize).toBe(32);
      expect(plan.byeCount).toBe(0);
      expect(plan.totalGroupMatches).toBe(8 * 6 + 8 * 3);
    });

    it('requires an exact count under STRICT', () => {
      const strict = config({
        groupStage: {
          ...DEFAULT_EXAMPLE_CONFIGURATION.groupStage,
          groupSizePolicy: GroupSizePolicy.STRICT,
        },
      });
      expect(validateAgainstTeamCount(strict, 16).ok).toBe(true);
      expect(validateAgainstTeamCount(strict, 14).ok).toBe(false);
    });

    it('rejects too few teams for the group count', () => {
      const result = validateAgainstTeamCount(DEFAULT_EXAMPLE_CONFIGURATION, 6);
      expect(result.ok).toBe(false);
    });

    it('rejects a topNPerGroup that exceeds the smallest group', () => {
      const alternative = config({
        groupStage: { ...DEFAULT_EXAMPLE_CONFIGURATION.groupStage, groupCount: 4, teamsPerGroup: 4 },
        qualification: { ...DEFAULT_EXAMPLE_CONFIGURATION.qualification, topNPerGroup: 3 },
      });
      // 9 teams across 4 groups gives sizes 3,2,2,2 — too small for a top 3.
      const result = validateAgainstTeamCount(alternative, 9);
      expect(result.ok).toBe(false);
    });

    it('rejects fewer than two teams outright', () => {
      const result = validateAgainstTeamCount(DEFAULT_EXAMPLE_CONFIGURATION, 1);
      expect(result.ok).toBe(false);
    });

    it('plans a single-elimination category from the team count directly', () => {
      const singleElimination = config({
        format: TournamentFormat.SINGLE_ELIMINATION,
        groupStage: { ...DEFAULT_EXAMPLE_CONFIGURATION.groupStage, enabled: false },
      });
      const plan = unwrap(validateAgainstTeamCount(singleElimination, 12));

      expect(plan.groupSizes).toEqual([]);
      expect(plan.totalQualifiers).toBe(12);
      expect(plan.bracketSize).toBe(16);
      expect(plan.byeCount).toBe(4);
      expect(plan.totalGroupMatches).toBe(0);
      expect(plan.totalKnockoutMatches).toBe(15);
    });

    it('counts the third place match when enabled', () => {
      const withThirdPlace = config({
        knockout: { ...DEFAULT_EXAMPLE_CONFIGURATION.knockout, thirdPlaceMatch: true },
      });
      const plan = unwrap(validateAgainstTeamCount(withThirdPlace, 16));
      expect(plan.totalKnockoutMatches).toBe(8);
    });
  });
});

describe('standings under an alternative point system', () => {
  it('ranks by match points when a non-unit system is configured', () => {
    const table = computeStandings({
      groupId: 'A',
      teams: teams('a', 'b', 'c'),
      matches: [
        completedMatch('a', 'b', [set(1, 21, 15), set(2, 21, 15)]),
        completedMatch('b', 'c', [set(1, 21, 15), set(2, 21, 15)]),
        completedMatch('c', 'a', [set(1, 21, 15), set(2, 21, 15)]),
      ],
      standingsRules: { ...DEFAULT_STANDINGS, pointsPerWin: 3, pointsPerLoss: 1 },
    });

    for (const row of table.rows) expect(row.matchPoints).toBe(4);
  });
});
