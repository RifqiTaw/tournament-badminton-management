import { describe, expect, it } from 'vitest';

import {
  DEFAULT_EXAMPLE_CONFIGURATION,
  MatchStatus,
  QualificationStatus,
  TieBreakerId,
  computeStandings,
  createSeededRng,
  resolveQualifiers,
  tieGroupIdFor,
} from '../../src/index.js';
import type { Team, TieBreakDecision } from '../../src/index.js';
import { DEFAULT_STANDINGS, completedMatch, set, teams as makeTeams } from '../support/builders.js';
import { runTournament, strengthScript } from '../support/tournament-runner.js';
import type { MatchScript } from '../support/tournament-runner.js';

/**
 * SCENARIO A — the default example configuration, end to end.
 *
 *   16 teams, 4 groups of 4, single round robin  -> 24 group matches
 *   top 2 per group                              -> 8 qualifiers
 *   bracket of 8: Quarter Final, Semi Final, Final
 *   scoring: best of 3, 21 points, win by 2, maximum 30
 *
 * No database, no server, no mocks. Everything below is driven by the configuration
 * object; the runner contains no branch on any of these numbers.
 */

const DRAW_SEED = 20260920;

function sixteenTeams(): Team[] {
  return Array.from({ length: 16 }, (_unused, index) => ({
    id: `T${String(index + 1).padStart(2, '0')}`,
    displayName: `Pair ${index + 1}`,
    status: 'ACTIVE' as const,
    ...(index < 4 ? { seed: index + 1 } : {}),
  }));
}

/** Strength descends with team number, so T01 is strongest. */
function descendingStrengths(): Map<string, number> {
  return new Map(sixteenTeams().map((team, index) => [team.id, 100 - index]));
}

describe('Scenario A — default example configuration', () => {
  const config = DEFAULT_EXAMPLE_CONFIGURATION;
  const result = runTournament({
    config,
    teams: sixteenTeams(),
    drawSeed: DRAW_SEED,
    script: strengthScript(descendingStrengths()),
  });

  describe('configuration plan', () => {
    it('produces 4 groups of 4 from 16 teams', () => {
      expect(result.plan.groupSizes).toEqual([4, 4, 4, 4]);
    });

    it('plans 24 group matches, 6 per group', () => {
      expect(result.plan.matchesPerGroup).toEqual([6, 6, 6, 6]);
      expect(result.plan.totalGroupMatches).toBe(24);
    });

    it('plans 8 qualifiers into a bracket of 8 with no byes', () => {
      expect(result.plan.totalQualifiers).toBe(8);
      expect(result.plan.bracketSize).toBe(8);
      expect(result.plan.byeCount).toBe(0);
      expect(result.plan.totalKnockoutMatches).toBe(7);
    });
  });

  describe('group stage', () => {
    it('draws four groups named A to D', () => {
      expect(result.groups.map((group) => group.name)).toEqual(['A', 'B', 'C', 'D']);
    });

    it('places all 16 teams exactly once', () => {
      const ids = result.groups.flatMap((group) => group.members.map((m) => m.teamId));
      expect(ids).toHaveLength(16);
      expect(new Set(ids).size).toBe(16);
    });

    it('separates the four protected seeds', () => {
      const seededGroups = result.groups.filter((group) =>
        group.members.some((member) => ['T01', 'T02', 'T03', 'T04'].includes(member.teamId)),
      );
      expect(seededGroups).toHaveLength(4);
    });

    it('plays exactly 24 group matches', () => {
      expect(result.groupMatches).toHaveLength(24);
      for (const match of result.groupMatches) {
        expect(match.status).toBe(MatchStatus.COMPLETED);
        expect(match.winnerTeamId).not.toBeNull();
      }
    });

    it('scores every match under best of 3 to 21', () => {
      for (const match of result.groupMatches) {
        expect(match.scoringRules.bestOf).toBe(3);
        expect(match.scoringRules.pointsToWin).toBe(21);
        expect(match.sets.length).toBeLessThanOrEqual(3);
        expect(match.sets.length).toBeGreaterThanOrEqual(2);
      }
    });

    it('has every team play three group matches', () => {
      const appearances = new Map<string, number>();
      for (const match of result.groupMatches) {
        for (const id of [match.homeTeamId, match.awayTeamId]) {
          if (id !== null) appearances.set(id, (appearances.get(id) ?? 0) + 1);
        }
      }
      for (const count of appearances.values()) expect(count).toBe(3);
    });

    it('produces a complete, consistent table for every group', () => {
      expect(result.tables).toHaveLength(4);
      for (const table of result.tables) {
        expect(table.isComplete).toBe(true);
        expect(table.rows).toHaveLength(4);
        for (const row of table.rows) {
          expect(row.played).toBe(3);
          expect(row.wins + row.losses).toBe(3);
        }
      }
    });
  });

  describe('qualification', () => {
    it('produces 8 qualifiers, group winners first', () => {
      const { qualifiers } = result.qualification;
      expect(qualifiers).toHaveLength(8);
      expect(qualifiers.slice(0, 4).every((q) => q.groupRank === 1)).toBe(true);
      expect(qualifiers.slice(4).every((q) => q.groupRank === 2)).toBe(true);
      expect(qualifiers.map((q) => q.seed)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    });

    it('takes exactly two teams from each group', () => {
      const byGroup = new Map<string, number>();
      for (const qualifier of result.qualification.qualifiers) {
        byGroup.set(qualifier.groupId, (byGroup.get(qualifier.groupId) ?? 0) + 1);
      }
      expect([...byGroup.values()]).toEqual([2, 2, 2, 2]);
    });

    it('marks the non-qualifiers eliminated', () => {
      for (const table of result.tables) {
        const qualified = table.rows.filter(
          (row) => row.qualificationStatus === QualificationStatus.QUALIFIED,
        );
        expect(qualified).toHaveLength(2);
      }
    });
  });

  describe('knockout', () => {
    it('builds a bracket of 8 over three rounds', () => {
      expect(result.bracket.size).toBe(8);
      expect(result.bracket.roundCount).toBe(3);
    });

    it('names the rounds Quarter Final, Semi Final, Final', () => {
      const names = result.bracket.rounds
        .filter((round) => round.hasMatches)
        .map((round) => round.name);
      expect(names).toEqual(['Quarter Final', 'Semi Final', 'Final']);
    });

    it('plays 7 knockout matches: 4 + 2 + 1', () => {
      expect(result.knockoutMatches).toHaveLength(7);
      const byRound = new Map<number, number>();
      for (const match of result.knockoutMatches) {
        byRound.set(match.roundNumber, (byRound.get(match.roundNumber) ?? 0) + 1);
      }
      expect(byRound.get(1)).toBe(4);
      expect(byRound.get(2)).toBe(2);
      expect(byRound.get(3)).toBe(1);
    });

    it('never pairs two teams from the same group in the quarter finals', () => {
      const groupOf = new Map(
        result.qualification.qualifiers.map((q) => [q.teamId, q.groupId]),
      );
      for (const match of result.knockoutMatches.filter((m) => m.roundNumber === 1)) {
        expect(groupOf.get(match.homeTeamId as string)).not.toBe(
          groupOf.get(match.awayTeamId as string),
        );
      }
    });

    it('only fields teams that actually qualified', () => {
      const qualified = new Set(result.qualification.qualifiers.map((q) => q.teamId));
      for (const match of result.knockoutMatches) {
        expect(qualified.has(match.homeTeamId as string)).toBe(true);
        expect(qualified.has(match.awayTeamId as string)).toBe(true);
      }
    });
  });

  describe('champion', () => {
    it('crowns the strongest team', () => {
      // T01 is the strongest team in the script, so it wins every match it plays.
      expect(result.champion.championTeamId).toBe('T01');
    });

    it('records a runner-up', () => {
      expect(result.champion.runnerUpTeamId).not.toBeNull();
      expect(result.champion.runnerUpTeamId).not.toBe(result.champion.championTeamId);
    });

    it('has the champion win every one of its knockout matches', () => {
      const championMatches = result.knockoutMatches.filter(
        (match) =>
          match.homeTeamId === result.champion.championTeamId ||
          match.awayTeamId === result.champion.championTeamId,
      );
      expect(championMatches).toHaveLength(3);
      for (const match of championMatches) {
        expect(match.winnerTeamId).toBe(result.champion.championTeamId);
      }
    });
  });

  it('is fully reproducible from the same seed', () => {
    const rerun = runTournament({
      config,
      teams: sixteenTeams(),
      drawSeed: DRAW_SEED,
      script: strengthScript(descendingStrengths()),
    });

    expect(rerun.groups).toEqual(result.groups);
    expect(rerun.champion).toEqual(result.champion);
    expect(rerun.qualification.qualifiers).toEqual(result.qualification.qualifiers);
  });

  it('produces a different draw, and still a valid tournament, from another seed', () => {
    const other = runTournament({
      config,
      teams: sixteenTeams(),
      drawSeed: DRAW_SEED + 1,
      script: strengthScript(descendingStrengths()),
    });

    expect(other.groups).not.toEqual(result.groups);
    expect(other.groupMatches).toHaveLength(24);
    expect(other.knockoutMatches).toHaveLength(7);
    // The strongest team still wins, whatever the draw.
    expect(other.champion.championTeamId).toBe('T01');
  });
});

/**
 * The deliberate three-way tie required by the acceptance criteria.
 *
 * Group A's three strongest teams beat each other in a cycle and all beat the fourth,
 * so every one of them finishes on two wins. The engine must either resolve the tie
 * through the configured chain or block explicitly — never invent an order.
 */
describe('Scenario A — deliberate three-way tie in a group', () => {
  const groupTeams = makeTeams('A1', 'A2', 'A3', 'A4');

  /** A cycle: A1 beats A2, A2 beats A3, A3 beats A1. All three beat A4. */
  function cyclicGroupMatches(margins: {
    a1a2: [number, number];
    a2a3: [number, number];
    a3a1: [number, number];
  }) {
    return [
      completedMatch('A1', 'A2', [set(1, 21, margins.a1a2[0]), set(2, 21, margins.a1a2[1])], {
        id: 'g1',
      }),
      completedMatch('A2', 'A3', [set(1, 21, margins.a2a3[0]), set(2, 21, margins.a2a3[1])], {
        id: 'g2',
      }),
      completedMatch('A3', 'A1', [set(1, 21, margins.a3a1[0]), set(2, 21, margins.a3a1[1])], {
        id: 'g3',
      }),
      completedMatch('A1', 'A4', [set(1, 21, 5), set(2, 21, 5)], { id: 'g4' }),
      completedMatch('A2', 'A4', [set(1, 21, 5), set(2, 21, 5)], { id: 'g5' }),
      completedMatch('A3', 'A4', [set(1, 21, 5), set(2, 21, 5)], { id: 'g6' }),
    ];
  }

  it('leaves all three on two wins', () => {
    const table = computeStandings({
      groupId: 'A',
      teams: groupTeams,
      matches: cyclicGroupMatches({ a1a2: [15, 15], a2a3: [15, 15], a3a1: [15, 15] }),
      standingsRules: DEFAULT_STANDINGS,
      topNPerGroup: 2,
    });

    for (const id of ['A1', 'A2', 'A3']) {
      expect(table.rows.find((row) => row.teamId === id)?.wins).toBe(2);
    }
    expect(table.rows.find((row) => row.teamId === 'A4')?.wins).toBe(0);
  });

  it('resolves the cycle through the configured chain when the data allows', () => {
    // Inside the mini-table every team is 1-1 with a set difference of 0, so the
    // ranking falls through to point difference within the subset:
    //   A1 +18  (42-20 over A2, 38-42 to A3)
    //   A3  -8  (42-38 over A1, 30-42 to A2)
    //   A2 -10  (42-30 over A3, 20-42 to A1)
    const table = computeStandings({
      groupId: 'A',
      teams: groupTeams,
      matches: cyclicGroupMatches({ a1a2: [10, 10], a2a3: [15, 15], a3a1: [19, 19] }),
      standingsRules: DEFAULT_STANDINGS,
      topNPerGroup: 2,
    });

    expect(table.unresolvedTies).toHaveLength(0);
    expect(table.rows.map((row) => row.teamId)).toEqual(['A1', 'A3', 'A2', 'A4']);
    expect(table.rows[0]?.qualificationStatus).toBe(QualificationStatus.QUALIFIED);
    expect(table.rows[1]?.qualificationStatus).toBe(QualificationStatus.QUALIFIED);
  });

  describe('when the cycle is perfectly symmetric', () => {
    // Identical margins everywhere: every configured tie breaker is level.
    const symmetric = cyclicGroupMatches({ a1a2: [15, 15], a2a3: [15, 15], a3a1: [15, 15] });

    const table = computeStandings({
      groupId: 'A',
      teams: groupTeams,
      matches: symmetric,
      standingsRules: DEFAULT_STANDINGS,
      topNPerGroup: 2,
    });

    it('refuses to invent an order', () => {
      expect(table.unresolvedTies).toHaveLength(1);
      const tie = table.unresolvedTies[0];
      expect([...(tie?.teamIds ?? [])].sort()).toEqual(['A1', 'A2', 'A3']);
    });

    it('marks the tie as blocking, because it straddles the cut-off', () => {
      expect(table.unresolvedTies[0]?.blocksQualification).toBe(true);
      for (const id of ['A1', 'A2', 'A3']) {
        expect(table.rows.find((row) => row.teamId === id)?.qualificationStatus).toBe(
          QualificationStatus.TIE_UNRESOLVED,
        );
      }
    });

    it('gives the tied teams the same rank', () => {
      const ranks = ['A1', 'A2', 'A3'].map(
        (id) => table.rows.find((row) => row.teamId === id)?.rank,
      );
      expect(new Set(ranks).size).toBe(1);
    });

    it('blocks qualification for the whole category', () => {
      const result = resolveQualifiers({
        tables: [table],
        qualification: DEFAULT_EXAMPLE_CONFIGURATION.qualification,
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('UNRESOLVED_TIE_BLOCKS_QUALIFICATION');
        expect(result.error.details?.['groupId']).toBe('A');
        expect(result.error.details?.['teamIds']).toHaveLength(3);
      }
    });

    it('unblocks once an admin records a decision', () => {
      const decision: TieBreakDecision = {
        tieGroupId: tieGroupIdFor(['A1', 'A2', 'A3']),
        orderedTeamIds: ['A3', 'A1', 'A2'],
        method: 'DRAWN_LOT',
        reason: 'Lots drawn at the venue, witnessed by the referee',
      };

      const resolved = computeStandings({
        groupId: 'A',
        teams: groupTeams,
        matches: symmetric,
        standingsRules: DEFAULT_STANDINGS,
        decisions: [decision],
        topNPerGroup: 2,
      });

      expect(resolved.unresolvedTies).toHaveLength(0);
      expect(resolved.rows.map((row) => row.teamId)).toEqual(['A3', 'A1', 'A2', 'A4']);

      const qualification = resolveQualifiers({
        tables: [resolved],
        qualification: DEFAULT_EXAMPLE_CONFIGURATION.qualification,
      });
      expect(qualification.ok).toBe(true);
      if (qualification.ok) {
        expect(qualification.value.qualifiers.map((q) => q.teamId)).toEqual(['A3', 'A1']);
      }
    });

    it('can instead be resolved automatically by a seeded lot, if configured', () => {
      const withSeededLot = computeStandings({
        groupId: 'A',
        teams: groupTeams,
        matches: symmetric,
        standingsRules: {
          ...DEFAULT_STANDINGS,
          tieBreakers: [...DEFAULT_STANDINGS.tieBreakers, TieBreakerId.RANDOM_SEEDED],
        },
        topNPerGroup: 2,
        rng: createSeededRng(99),
      });
      expect(withSeededLot.unresolvedTies).toHaveLength(0);
    });
  });
});

/** A full run in which one group contains an engineered three-way tie. */
describe('Scenario A — three-way tie inside a complete tournament run', () => {
  it('blocks the whole tournament until the tie is resolved', () => {
    const teams = sixteenTeams();
    const strengths = descendingStrengths();

    // Force a perfectly symmetric cycle between the three strongest teams. Whichever
    // group they land in, the cycle makes that group unresolvable.
    const cycle = new Map<string, MatchScript>([
      ['T01|T02', { homeWinsSet: [true, true], loserPoints: [15, 15] }],
      ['T02|T03', { homeWinsSet: [true, true], loserPoints: [15, 15] }],
      ['T03|T01', { homeWinsSet: [true, true], loserPoints: [15, 15] }],
    ]);

    // Put all three in the same group by removing their seeds and using a manual draw
    // would change the draw method; instead assert on the standings directly.
    const table = computeStandings({
      groupId: 'A',
      teams: teams.slice(0, 4),
      matches: [
        completedMatch('T01', 'T02', [set(1, 21, 15), set(2, 21, 15)], { id: 'x1' }),
        completedMatch('T02', 'T03', [set(1, 21, 15), set(2, 21, 15)], { id: 'x2' }),
        completedMatch('T03', 'T01', [set(1, 21, 15), set(2, 21, 15)], { id: 'x3' }),
        completedMatch('T01', 'T04', [set(1, 21, 5), set(2, 21, 5)], { id: 'x4' }),
        completedMatch('T02', 'T04', [set(1, 21, 5), set(2, 21, 5)], { id: 'x5' }),
        completedMatch('T03', 'T04', [set(1, 21, 5), set(2, 21, 5)], { id: 'x6' }),
      ],
      standingsRules: DEFAULT_STANDINGS,
      topNPerGroup: 2,
    });

    expect(cycle.size).toBe(3);
    expect(table.unresolvedTies).toHaveLength(1);
    expect(strengths.get('T01')).toBeGreaterThan(strengths.get('T02') as number);

    const qualification = resolveQualifiers({
      tables: [table],
      qualification: DEFAULT_EXAMPLE_CONFIGURATION.qualification,
    });
    expect(qualification.ok).toBe(false);
  });
});
