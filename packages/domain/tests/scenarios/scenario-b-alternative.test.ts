import { describe, expect, it } from 'vitest';

import {
  BracketSizePolicy,
  ByePolicy,
  DEFAULT_EXAMPLE_CONFIGURATION,
  DrawMethod,
  FixtureOrderingMethod,
  GroupSizePolicy,
  MatchStatus,
  RetirementPolicy,
  SeedingStrategy,
  TieBreakerId,
  TournamentFormat,
  UnresolvedTiePolicy,
  WalkoverPolicy,
  validateStructure,
} from '../../src/index.js';
import type { Team, TournamentConfiguration } from '../../src/index.js';
import { runTournament, strengthScript } from '../support/tournament-runner.js';

/**
 * SCENARIO B — a fundamentally different configuration.
 *
 *   15 teams, 3 groups of 5, single round robin  -> 30 group matches
 *   top 1 per group plus the best runner-up      -> 4 qualifiers
 *   bracket of 4: Semifinal, Final
 *   scoring: best of 5, 15 points, win by 2, no cap
 *
 * THIS IS THE GENERICITY TEST.
 *
 * Nothing below changes a line of engine or runner code. The only difference from
 * Scenario A is the configuration object and the team list. If this scenario ever
 * requires a source change, the engine is not configuration-driven and Phase 1 is
 * not complete.
 */

const DRAW_SEED = 771104;

/** A configuration that shares no interesting value with the default example. */
const SCENARIO_B_CONFIGURATION: TournamentConfiguration = {
  version: 1,
  format: TournamentFormat.GROUP_KNOCKOUT,
  groupStage: {
    enabled: true,
    groupCount: 3,
    teamsPerGroup: 5,
    matchesPerOpponent: 1,
    groupSizePolicy: GroupSizePolicy.STRICT,
    orderingMethod: FixtureOrderingMethod.CIRCLE,
  },
  qualification: {
    topNPerGroup: 1,
    includeBestThirds: true,
    bestThirdCount: 1,
    bestThirdComparison: [
      TieBreakerId.WINS,
      TieBreakerId.SET_DIFFERENCE,
      TieBreakerId.POINT_DIFFERENCE,
    ],
    normaliseAcrossUnequalGroups: true,
  },
  knockout: {
    enabled: true,
    bracketSizePolicy: BracketSizePolicy.NEXT_POWER_OF_TWO,
    byePolicy: ByePolicy.TOP_SEEDS,
    seedingStrategy: SeedingStrategy.STANDARD_SEEDED,
    thirdPlaceMatch: false,
    roundOverrides: [],
  },
  scoring: {
    bestOf: 5,
    pointsToWin: 15,
    winBy: 2,
    maxPoints: null,
    decidingSetRules: null,
    walkoverPolicy: WalkoverPolicy.CREDIT_MINIMUM_WIN,
    retirementPolicy: RetirementPolicy.KEEP_PLAYED_SETS,
  },
  standings: {
    pointsPerWin: 1,
    pointsPerLoss: 0,
    tieBreakers: [
      TieBreakerId.HEAD_TO_HEAD,
      TieBreakerId.SET_DIFFERENCE,
      TieBreakerId.POINT_DIFFERENCE,
    ],
    countWalkoverPoints: false,
    countRetirementPoints: true,
    unresolvedTiePolicy: UnresolvedTiePolicy.MANUAL_DECISION,
  },
  draw: {
    method: DrawMethod.RANDOM_SEEDED,
    useSeeds: true,
    seedCount: 3,
    separateSameClub: false,
  },
};

function fifteenTeams(): Team[] {
  return Array.from({ length: 15 }, (_unused, index) => ({
    id: `P${String(index + 1).padStart(2, '0')}`,
    displayName: `Player ${index + 1}`,
    status: 'ACTIVE' as const,
    ...(index < 3 ? { seed: index + 1 } : {}),
  }));
}

function descendingStrengths(): Map<string, number> {
  return new Map(fifteenTeams().map((team, index) => [team.id, 100 - index]));
}

describe('Scenario B — a different configuration, no code changes', () => {
  const config = SCENARIO_B_CONFIGURATION;

  it('is a structurally valid configuration', () => {
    expect(validateStructure(config).ok).toBe(true);
  });

  it('shares none of the default example values that matter', () => {
    const defaults = DEFAULT_EXAMPLE_CONFIGURATION;
    expect(config.groupStage.groupCount).not.toBe(defaults.groupStage.groupCount);
    expect(config.groupStage.teamsPerGroup).not.toBe(defaults.groupStage.teamsPerGroup);
    expect(config.qualification.topNPerGroup).not.toBe(defaults.qualification.topNPerGroup);
    expect(config.scoring.bestOf).not.toBe(defaults.scoring.bestOf);
    expect(config.scoring.pointsToWin).not.toBe(defaults.scoring.pointsToWin);
    expect(config.scoring.maxPoints).not.toBe(defaults.scoring.maxPoints);
    expect(config.knockout.seedingStrategy).not.toBe(defaults.knockout.seedingStrategy);
  });

  const result = runTournament({
    config,
    teams: fifteenTeams(),
    drawSeed: DRAW_SEED,
    script: strengthScript(descendingStrengths()),
  });

  describe('configuration plan', () => {
    it('produces 3 groups of 5 from 15 teams', () => {
      expect(result.plan.groupSizes).toEqual([5, 5, 5]);
    });

    it('plans 30 group matches, 10 per group', () => {
      expect(result.plan.matchesPerGroup).toEqual([10, 10, 10]);
      expect(result.plan.totalGroupMatches).toBe(30);
    });

    it('plans 4 qualifiers into a bracket of 4 with no byes', () => {
      expect(result.plan.totalQualifiers).toBe(4);
      expect(result.plan.bracketSize).toBe(4);
      expect(result.plan.byeCount).toBe(0);
      expect(result.plan.totalKnockoutMatches).toBe(3);
    });
  });

  describe('group stage', () => {
    it('draws three groups of five', () => {
      expect(result.groups).toHaveLength(3);
      expect(result.groups.map((group) => group.name)).toEqual(['A', 'B', 'C']);
      for (const group of result.groups) expect(group.members).toHaveLength(5);
    });

    it('plays 30 group matches', () => {
      expect(result.groupMatches).toHaveLength(30);
      for (const match of result.groupMatches) {
        expect(match.status).toBe(MatchStatus.COMPLETED);
      }
    });

    it('has every team play four group matches', () => {
      const appearances = new Map<string, number>();
      for (const match of result.groupMatches) {
        for (const id of [match.homeTeamId, match.awayTeamId]) {
          if (id !== null) appearances.set(id, (appearances.get(id) ?? 0) + 1);
        }
      }
      expect(appearances.size).toBe(15);
      for (const count of appearances.values()) expect(count).toBe(4);
    });

    it('scores every match under best of 5 to 15 with no cap', () => {
      for (const match of result.groupMatches) {
        expect(match.scoringRules.bestOf).toBe(5);
        expect(match.scoringRules.pointsToWin).toBe(15);
        expect(match.scoringRules.maxPoints).toBeNull();

        // A best-of-5 needs three sets to win and can run to five.
        expect(match.sets.length).toBeGreaterThanOrEqual(3);
        expect(match.sets.length).toBeLessThanOrEqual(5);

        for (const played of match.sets) {
          const winningScore = Math.max(played.homeScore, played.awayScore);
          expect(winningScore).toBe(15);
        }
      }
    });

    it('produces a complete table per group, four matches each', () => {
      expect(result.tables).toHaveLength(3);
      for (const table of result.tables) {
        expect(table.isComplete).toBe(true);
        expect(table.rows).toHaveLength(5);
        for (const row of table.rows) expect(row.played).toBe(4);
      }
    });
  });

  describe('qualification', () => {
    it('produces exactly 4 qualifiers', () => {
      expect(result.qualification.qualifiers).toHaveLength(4);
    });

    it('takes one winner per group plus one best runner-up', () => {
      const { qualifiers } = result.qualification;
      const winners = qualifiers.filter((q) => q.groupRank === 1);
      const extras = qualifiers.filter((q) => q.viaBestThird);

      expect(winners).toHaveLength(3);
      expect(extras).toHaveLength(1);
      expect(extras[0]?.groupRank).toBe(2);
    });

    it('seeds the qualifiers 1 to 4 with the extra qualifier last', () => {
      expect(result.qualification.qualifiers.map((q) => q.seed)).toEqual([1, 2, 3, 4]);
      expect(result.qualification.qualifiers[3]?.viaBestThird).toBe(true);
    });

    it('draws each group winner from a different group', () => {
      const winnerGroups = result.qualification.qualifiers
        .filter((q) => q.groupRank === 1)
        .map((q) => q.groupId);
      expect(new Set(winnerGroups).size).toBe(3);
    });
  });

  describe('knockout', () => {
    it('builds a bracket of 4 over two rounds', () => {
      expect(result.bracket.size).toBe(4);
      expect(result.bracket.roundCount).toBe(2);
    });

    it('names the rounds Semifinal and Final', () => {
      const names = result.bracket.rounds
        .filter((round) => round.hasMatches)
        .map((round) => round.name);
      expect(names).toEqual(['Semifinal', 'Final']);
    });

    it('plays 3 knockout matches: 2 + 1', () => {
      expect(result.knockoutMatches).toHaveLength(3);
      expect(result.knockoutMatches.filter((m) => m.roundNumber === 1)).toHaveLength(2);
      expect(result.knockoutMatches.filter((m) => m.roundNumber === 2)).toHaveLength(1);
    });

    it('pairs seed 1 against seed 4 and seed 2 against seed 3', () => {
      const seedOf = new Map(result.qualification.qualifiers.map((q) => [q.teamId, q.seed]));
      const semiFinals = result.knockoutMatches.filter((m) => m.roundNumber === 1);

      const pairings = semiFinals.map((match) =>
        [seedOf.get(match.homeTeamId as string), seedOf.get(match.awayTeamId as string)]
          .sort((a, b) => (a ?? 0) - (b ?? 0))
          .join('v'),
      );
      expect(pairings.sort()).toEqual(['1v4', '2v3']);
    });

    it('scores knockout matches under the same best-of-5 rules', () => {
      for (const match of result.knockoutMatches) {
        expect(match.scoringRules.bestOf).toBe(5);
        expect(match.sets.length).toBeGreaterThanOrEqual(3);
      }
    });
  });

  describe('champion', () => {
    it('crowns the strongest team', () => {
      expect(result.champion.championTeamId).toBe('P01');
    });

    it('produces a runner-up who is not the champion', () => {
      expect(result.champion.runnerUpTeamId).not.toBeNull();
      expect(result.champion.runnerUpTeamId).not.toBe(result.champion.championTeamId);
    });

    it('differs from the Scenario A shape entirely', () => {
      // Different team pool, different bracket, different round count.
      expect(result.champion.championTeamId).not.toBe('T01');
      expect(result.bracket.size).not.toBe(8);
      expect(result.knockoutMatches).toHaveLength(3);
    });
  });

  it('is fully reproducible from the same seed', () => {
    const rerun = runTournament({
      config,
      teams: fifteenTeams(),
      drawSeed: DRAW_SEED,
      script: strengthScript(descendingStrengths()),
    });
    expect(rerun.groups).toEqual(result.groups);
    expect(rerun.champion).toEqual(result.champion);
  });
});

/**
 * A third shape, to show the byes path works through the same runner: 3 groups of 5,
 * winners only, which gives 3 qualifiers into a bracket of 4 with one bye.
 */
describe('Scenario B variant — an odd qualifier count producing a bye', () => {
  const config: TournamentConfiguration = {
    ...SCENARIO_B_CONFIGURATION,
    qualification: {
      ...SCENARIO_B_CONFIGURATION.qualification,
      includeBestThirds: false,
      bestThirdCount: 0,
    },
  };

  const result = runTournament({
    config,
    teams: fifteenTeams(),
    drawSeed: DRAW_SEED,
    script: strengthScript(descendingStrengths()),
  });

  it('plans 3 qualifiers into a bracket of 4 with one bye', () => {
    expect(result.plan.totalQualifiers).toBe(3);
    expect(result.plan.bracketSize).toBe(4);
    expect(result.plan.byeCount).toBe(1);
  });

  it('gives the bye to the top seed', () => {
    const topSeed = result.qualification.qualifiers.find((q) => q.seed === 1);
    // The top seed plays only the final, because its semi final was a bye.
    const appearances = result.knockoutMatches.filter(
      (match) =>
        match.homeTeamId === topSeed?.teamId || match.awayTeamId === topSeed?.teamId,
    );
    expect(appearances).toHaveLength(1);
    expect(appearances[0]?.roundNumber).toBe(2);
  });

  it('plays only two knockout matches', () => {
    // A bracket of 4 with one bye has one semi final and one final.
    expect(result.knockoutMatches).toHaveLength(2);
  });

  it('still crowns a champion', () => {
    expect(result.champion.championTeamId).toBe('P01');
  });
});

/**
 * A fourth shape: pure single elimination, no group stage at all. Proves that the
 * format switch is configuration rather than a separate code path.
 */
describe('Scenario B variant — single elimination with no groups', () => {
  it('validates as a coherent configuration', () => {
    const config: TournamentConfiguration = {
      ...SCENARIO_B_CONFIGURATION,
      format: TournamentFormat.SINGLE_ELIMINATION,
      groupStage: { ...SCENARIO_B_CONFIGURATION.groupStage, enabled: false },
    };
    expect(validateStructure(config).ok).toBe(true);
  });
});
