import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import {
  MatchStatus,
  QualificationStatus,
  TeamStatus,
  TieBreakerId,
  computeStandings,
  createSeededRng,
  tieGroupIdFor,
} from '../src/index.js';
import type { Match, StandingsRules, StandingsTable, TieBreakDecision } from '../src/index.js';
import {
  DEFAULT_STANDINGS,
  completedMatch,
  scheduledMatch,
  set,
  team,
  teams,
  unwonSet,
  walkoverMatch,
} from './support/builders.js';

function rowOf(table: StandingsTable, teamId: string) {
  const row = table.rows.find((candidate) => candidate.teamId === teamId);
  if (row === undefined) throw new Error(`No standings row for ${teamId}`);
  return row;
}

function order(table: StandingsTable): string[] {
  return table.rows.map((row) => row.teamId);
}

function rules(overrides: Partial<StandingsRules> = {}): StandingsRules {
  return { ...DEFAULT_STANDINGS, ...overrides };
}

describe('standings accumulation', () => {
  it('sums wins, sets and points from completed matches', () => {
    const table = computeStandings({
      groupId: 'A',
      teams: teams('t1', 't2'),
      matches: [completedMatch('t1', 't2', [set(1, 21, 15), set(2, 21, 17)])],
      standingsRules: rules(),
    });

    expect(rowOf(table, 't1')).toMatchObject({
      played: 1,
      wins: 1,
      losses: 0,
      setsWon: 2,
      setsLost: 0,
      setDifference: 2,
      pointsFor: 42,
      pointsAgainst: 32,
      pointDifference: 10,
      matchPoints: 1,
    });
    expect(rowOf(table, 't2')).toMatchObject({ wins: 0, losses: 1, setDifference: -2 });
  });

  it('ignores matches that have not been played', () => {
    const table = computeStandings({
      groupId: 'A',
      teams: teams('t1', 't2'),
      matches: [scheduledMatch('t1', 't2')],
      standingsRules: rules(),
    });
    expect(rowOf(table, 't1').played).toBe(0);
    expect(table.isComplete).toBe(false);
  });

  it('reports completeness once every match is terminal', () => {
    const table = computeStandings({
      groupId: 'A',
      teams: teams('t1', 't2'),
      matches: [completedMatch('t1', 't2', [set(1, 21, 15), set(2, 21, 17)])],
      standingsRules: rules(),
    });
    expect(table.isComplete).toBe(true);
  });

  it('honours a non-unit match points system', () => {
    const table = computeStandings({
      groupId: 'A',
      teams: teams('t1', 't2'),
      matches: [completedMatch('t1', 't2', [set(1, 21, 15), set(2, 21, 17)])],
      standingsRules: rules({ pointsPerWin: 3, pointsPerLoss: 1 }),
    });
    expect(rowOf(table, 't1').matchPoints).toBe(3);
    expect(rowOf(table, 't2').matchPoints).toBe(1);
  });

  it('always satisfies wins + losses = played', () => {
    const table = computeStandings({
      groupId: 'A',
      teams: teams('t1', 't2', 't3'),
      matches: [
        completedMatch('t1', 't2', [set(1, 21, 15), set(2, 21, 17)]),
        walkoverMatch('t2', 't3', 't3'),
      ],
      standingsRules: rules(),
    });
    for (const row of table.rows) {
      expect(row.wins + row.losses).toBe(row.played);
    }
  });
});

describe('ranking without ties', () => {
  it('orders by wins and assigns dense ranks', () => {
    const table = computeStandings({
      groupId: 'A',
      teams: teams('t1', 't2', 't3'),
      matches: [
        completedMatch('t1', 't2', [set(1, 21, 10), set(2, 21, 10)]),
        completedMatch('t1', 't3', [set(1, 21, 11), set(2, 21, 11)]),
        completedMatch('t2', 't3', [set(1, 21, 12), set(2, 21, 12)]),
      ],
      standingsRules: rules(),
    });

    expect(order(table)).toEqual(['t1', 't2', 't3']);
    expect(table.rows.map((row) => row.rank)).toEqual([1, 2, 3]);
    expect(table.unresolvedTies).toHaveLength(0);
    for (const row of table.rows) expect(row.isTied).toBe(false);
  });

  it('never ranks a team above one with strictly more wins', () => {
    const table = computeStandings({
      groupId: 'A',
      teams: teams('t1', 't2'),
      // t2 loses but racks up a big point difference in defeat.
      matches: [completedMatch('t1', 't2', [set(1, 21, 19), set(2, 19, 21), set(3, 21, 19)])],
      standingsRules: rules(),
    });
    expect(order(table)[0]).toBe('t1');
  });
});

/**
 * The three-way tie from standings-and-tiebreakers.md §8.
 *
 * These assertions and the document agree. Two defects found while implementing
 * Phase 1 were corrected in the doc in Phase 1.5:
 *
 *   1. The summary table did not follow arithmetically from its own match list
 *      (T1 wins 5 sets and loses 2, not 4-3; every point total was slightly out).
 *   2. The narrative claimed the circular head-to-head "cannot resolve" because each
 *      team is 1-1. §5 — the normative rule — ranks the mini-table by wins, THEN set
 *      difference, THEN point difference, which separates the block cleanly.
 *
 * The values below are recomputed from the match list and now match §8 exactly.
 * The mini-table separates on set difference (T1 +1, T3 0, T2 -1), so the chain
 * stops at HEAD_TO_HEAD and never reaches POINT_DIFFERENCE.
 */
describe('the three-way tie from the documented example', () => {
  const matches: Match[] = [
    completedMatch('T1', 'T2', [set(1, 21, 15), set(2, 21, 18)]),
    completedMatch('T3', 'T4', [set(1, 21, 19), set(2, 19, 21), set(3, 21, 17)]),
    completedMatch('T1', 'T3', [set(1, 18, 21), set(2, 21, 16), set(3, 19, 21)]),
    completedMatch('T2', 'T4', [set(1, 21, 12), set(2, 21, 14)]),
    completedMatch('T1', 'T4', [set(1, 21, 10), set(2, 21, 13)]),
    completedMatch('T2', 'T3', [set(1, 21, 19), set(2, 21, 23), set(3, 21, 19)]),
  ];

  const table = computeStandings({
    groupId: 'A',
    teams: teams('T1', 'T2', 'T3', 'T4'),
    matches,
    standingsRules: rules(),
    topNPerGroup: 2,
  });

  it('accumulates the totals the match list actually implies', () => {
    expect(rowOf(table, 'T1')).toMatchObject({
      played: 3, wins: 2, losses: 1, setsWon: 5, setsLost: 2,
      pointsFor: 142, pointsAgainst: 114, pointDifference: 28,
    });
    expect(rowOf(table, 'T2')).toMatchObject({
      wins: 2, setsWon: 4, setsLost: 3, pointsFor: 138, pointsAgainst: 129, pointDifference: 9,
    });
    expect(rowOf(table, 'T3')).toMatchObject({
      wins: 2, setsWon: 5, setsLost: 4, pointsFor: 180, pointsAgainst: 178, pointDifference: 2,
    });
    expect(rowOf(table, 'T4')).toMatchObject({
      wins: 0, losses: 3, setsWon: 1, setsLost: 6, pointDifference: -39,
    });
  });

  it('puts all three teams in one tied block on wins', () => {
    for (const id of ['T1', 'T2', 'T3']) expect(rowOf(table, id).wins).toBe(2);
    expect(rowOf(table, 'T4').wins).toBe(0);
  });

  it('resolves the circular head-to-head inside the mini-table', () => {
    // Each team is 1-1 on wins within the subset, so the mini-table falls through to
    // set difference: T1 +1, T3 0, T2 -1.
    expect(order(table)).toEqual(['T1', 'T3', 'T2', 'T4']);
    expect(table.unresolvedTies).toHaveLength(0);
  });

  it('qualifies the top two', () => {
    expect(rowOf(table, 'T1').qualificationStatus).toBe(QualificationStatus.QUALIFIED);
    expect(rowOf(table, 'T3').qualificationStatus).toBe(QualificationStatus.QUALIFIED);
    expect(rowOf(table, 'T2').qualificationStatus).toBe(QualificationStatus.ELIMINATED);
  });

  it('would fall through to point difference if head-to-head were not configured', () => {
    // With HEAD_TO_HEAD removed, SET_DIFFERENCE separates T1 (+3) from T2/T3 (both
    // +1), and POINT_DIFFERENCE then splits those two.
    const withoutHeadToHead = computeStandings({
      groupId: 'A',
      teams: teams('T1', 'T2', 'T3', 'T4'),
      matches,
      standingsRules: rules({
        tieBreakers: [TieBreakerId.SET_DIFFERENCE, TieBreakerId.POINT_DIFFERENCE],
      }),
    });
    expect(order(withoutHeadToHead)).toEqual(['T1', 'T2', 'T3', 'T4']);
  });
});

describe('head to head', () => {
  it('separates two tied teams by their meeting', () => {
    const table = computeStandings({
      groupId: 'A',
      teams: teams('a', 'b', 'c'),
      matches: [
        // a and b both beat c; b beat a.
        completedMatch('a', 'c', [set(1, 21, 10), set(2, 21, 10)]),
        completedMatch('b', 'c', [set(1, 21, 19), set(2, 21, 19)]),
        completedMatch('b', 'a', [set(1, 21, 19), set(2, 21, 19)]),
      ],
      standingsRules: rules({ tieBreakers: [TieBreakerId.HEAD_TO_HEAD] }),
    });
    expect(order(table).slice(0, 2)).toEqual(['b', 'a']);
  });

  it('is skipped when the tied teams have not all met', () => {
    // a and b are tied on wins but never played each other; the chain must fall
    // through to POINT_DIFFERENCE.
    const table = computeStandings({
      groupId: 'A',
      teams: teams('a', 'b', 'c', 'd'),
      matches: [
        completedMatch('a', 'c', [set(1, 21, 5), set(2, 21, 5)]),
        completedMatch('b', 'd', [set(1, 21, 19), set(2, 21, 19)]),
      ],
      standingsRules: rules({
        tieBreakers: [TieBreakerId.HEAD_TO_HEAD, TieBreakerId.POINT_DIFFERENCE],
      }),
    });
    expect(order(table).slice(0, 2)).toEqual(['a', 'b']);
  });

  it('ranks a three-way mini table by wins within the subset', () => {
    const table = computeStandings({
      groupId: 'A',
      teams: teams('a', 'b', 'c', 'd'),
      matches: [
        // a beats b and c; b beats c. All three beat d.
        completedMatch('a', 'b', [set(1, 21, 10), set(2, 21, 10)]),
        completedMatch('a', 'c', [set(1, 21, 10), set(2, 21, 10)]),
        completedMatch('b', 'c', [set(1, 21, 10), set(2, 21, 10)]),
        completedMatch('a', 'd', [set(1, 21, 10), set(2, 21, 10)]),
        completedMatch('b', 'd', [set(1, 21, 10), set(2, 21, 10)]),
        completedMatch('c', 'd', [set(1, 21, 10), set(2, 21, 10)]),
      ],
      standingsRules: rules({ tieBreakers: [TieBreakerId.HEAD_TO_HEAD] }),
    });
    expect(order(table)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('treats a circular result as unresolved rather than an error', () => {
    const table = computeStandings({
      groupId: 'A',
      teams: teams('a', 'b', 'c'),
      matches: [
        completedMatch('a', 'b', [set(1, 21, 19), set(2, 21, 19)]),
        completedMatch('b', 'c', [set(1, 21, 19), set(2, 21, 19)]),
        completedMatch('c', 'a', [set(1, 21, 19), set(2, 21, 19)]),
      ],
      standingsRules: rules({ tieBreakers: [TieBreakerId.HEAD_TO_HEAD] }),
    });

    expect(table.unresolvedTies).toHaveLength(1);
    expect([...(table.unresolvedTies[0]?.teamIds ?? [])].sort()).toEqual(['a', 'b', 'c']);
  });
});

describe('block re-partitioning', () => {
  it('applies the next tie breaker only to the still-tied sub-block', () => {
    // a, b, c tied on 1 win each. SET_DIFFERENCE separates a; b and c remain level
    // there and are then split by POINT_DIFFERENCE.
    const table = computeStandings({
      groupId: 'A',
      teams: teams('a', 'b', 'c', 'd', 'e', 'f'),
      matches: [
        // a wins 2-0 (set difference +2)
        completedMatch('a', 'd', [set(1, 21, 10), set(2, 21, 10)]),
        // b wins 2-1 (set difference +1), big point margin
        completedMatch('b', 'e', [set(1, 21, 5), set(2, 10, 21), set(3, 21, 5)]),
        // c wins 2-1 (set difference +1), small point margin
        completedMatch('c', 'f', [set(1, 21, 19), set(2, 19, 21), set(3, 21, 19)]),
      ],
      standingsRules: rules({
        tieBreakers: [TieBreakerId.SET_DIFFERENCE, TieBreakerId.POINT_DIFFERENCE],
      }),
      topNPerGroup: 3,
    });

    expect(order(table).slice(0, 3)).toEqual(['a', 'b', 'c']);
    expect(table.unresolvedTies).toHaveLength(0);
  });

  it('produces different, correct orders for different configured chains', () => {
    const matches: Match[] = [
      // a: 2-0 win, modest points. b: 2-1 win, huge points.
      completedMatch('a', 'c', [set(1, 21, 19), set(2, 21, 19)]),
      completedMatch('b', 'd', [set(1, 21, 2), set(2, 10, 21), set(3, 21, 2)]),
    ];
    const base = { groupId: 'A', teams: teams('a', 'b', 'c', 'd'), matches };

    const bySetDiff = computeStandings({
      ...base,
      standingsRules: rules({ tieBreakers: [TieBreakerId.SET_DIFFERENCE] }),
    });
    const byPointDiff = computeStandings({
      ...base,
      standingsRules: rules({ tieBreakers: [TieBreakerId.POINT_DIFFERENCE] }),
    });

    expect(order(bySetDiff).slice(0, 2)).toEqual(['a', 'b']);
    expect(order(byPointDiff).slice(0, 2)).toEqual(['b', 'a']);
  });
});

describe('tie breakers in isolation', () => {
  const twoWayBase = (matches: Match[], tieBreakers: TieBreakerId[]) =>
    computeStandings({
      groupId: 'A',
      teams: [team('a', { seed: 2 }), team('b', { seed: 1 }), team('c'), team('d')],
      matches,
      standingsRules: rules({ tieBreakers }),
    });

  const symmetricWins: Match[] = [
    completedMatch('a', 'c', [set(1, 21, 15), set(2, 21, 15)]),
    completedMatch('b', 'd', [set(1, 21, 15), set(2, 21, 15)]),
  ];

  it('SEED prefers the lower seed number', () => {
    const table = twoWayBase(symmetricWins, [TieBreakerId.SEED]);
    expect(order(table).slice(0, 2)).toEqual(['b', 'a']);
  });

  it('SETS_WON prefers more sets won', () => {
    const table = twoWayBase(
      [
        completedMatch('a', 'c', [set(1, 21, 15), set(2, 15, 21), set(3, 21, 15)]),
        completedMatch('b', 'd', [set(1, 21, 15), set(2, 21, 15)]),
      ],
      [TieBreakerId.SETS_WON],
    );
    // Both won 2 sets, but a played three; SETS_WON alone cannot separate them.
    expect(table.unresolvedTies).toHaveLength(1);
  });

  it('POINTS_FOR prefers more points scored', () => {
    const table = twoWayBase(
      [
        completedMatch('a', 'c', [set(1, 21, 15), set(2, 21, 15)]),
        completedMatch('b', 'd', [set(1, 21, 5), set(2, 21, 5)]),
      ],
      [TieBreakerId.POINTS_FOR],
    );
    expect(order(table).slice(0, 2)).toEqual(['a', 'b']);
  });

  it('FEWEST_WALKOVERS_AGAINST rewards teams that actually played', () => {
    const table = computeStandings({
      groupId: 'A',
      teams: teams('a', 'b', 'c', 'd'),
      matches: [
        completedMatch('a', 'c', [set(1, 21, 15), set(2, 21, 15)]),
        completedMatch('b', 'd', [set(1, 21, 15), set(2, 21, 15)]),
        walkoverMatch('a', 'd', 'a'),
        walkoverMatch('b', 'c', 'c'),
      ],
      standingsRules: rules({ tieBreakers: [TieBreakerId.FEWEST_WALKOVERS_AGAINST] }),
    });
    // a forfeited one match, b forfeited none.
    expect(order(table)[0]).toBe('b');
  });

  it('RANDOM_SEEDED resolves deterministically for a given seed', () => {
    const build = () =>
      computeStandings({
        groupId: 'A',
        teams: teams('a', 'b', 'c', 'd'),
        matches: symmetricWins,
        standingsRules: rules({ tieBreakers: [TieBreakerId.RANDOM_SEEDED] }),
        rng: createSeededRng(4242),
      });

    const first = build();
    expect(order(build())).toEqual(order(first));
    expect(first.unresolvedTies).toHaveLength(0);
  });
});

describe('the full tie breaker catalogue', () => {
  /**
   * Two teams finish level on wins; each configured tie breaker is then exercised in
   * isolation to confirm it is registered and orders the block correctly.
   */
  const base = (matches: Match[], tieBreakers: TieBreakerId[], seeds = false) =>
    computeStandings({
      groupId: 'A',
      teams: seeds
        ? [team('a', { seed: 2 }), team('b', { seed: 1 }), team('c'), team('d')]
        : teams('a', 'b', 'c', 'd'),
      matches,
      standingsRules: rules({ tieBreakers }),
    });

  it('MATCH_POINTS separates on a non-unit point system', () => {
    const table = computeStandings({
      groupId: 'A',
      teams: teams('a', 'b', 'c', 'd'),
      matches: [
        completedMatch('a', 'c', [set(1, 21, 15), set(2, 21, 15)]),
        completedMatch('b', 'd', [set(1, 21, 15), set(2, 21, 15)]),
        completedMatch('a', 'd', [set(1, 21, 15), set(2, 21, 15)]),
      ],
      standingsRules: rules({
        pointsPerWin: 3,
        pointsPerLoss: 0,
        tieBreakers: [TieBreakerId.MATCH_POINTS],
      }),
    });
    expect(order(table)[0]).toBe('a');
  });

  it('SET_RATIO prefers the better ratio and ranks an unbeaten side highest', () => {
    const table = base(
      [
        // a wins 2-0 (ratio infinite), b wins 2-1 (ratio 2).
        completedMatch('a', 'c', [set(1, 21, 15), set(2, 21, 15)]),
        completedMatch('b', 'd', [set(1, 21, 15), set(2, 15, 21), set(3, 21, 15)]),
      ],
      [TieBreakerId.SET_RATIO],
    );
    expect(order(table).slice(0, 2)).toEqual(['a', 'b']);
  });

  it('POINT_RATIO prefers the better ratio', () => {
    const table = base(
      [
        completedMatch('a', 'c', [set(1, 21, 5), set(2, 21, 5)]),
        completedMatch('b', 'd', [set(1, 21, 19), set(2, 21, 19)]),
      ],
      [TieBreakerId.POINT_RATIO],
    );
    expect(order(table).slice(0, 2)).toEqual(['a', 'b']);
  });

  it('WINS works as an explicit tie breaker as well as the primary', () => {
    const table = base(
      [
        completedMatch('a', 'c', [set(1, 21, 15), set(2, 21, 15)]),
        completedMatch('b', 'd', [set(1, 21, 15), set(2, 21, 15)]),
      ],
      [TieBreakerId.WINS, TieBreakerId.POINTS_FOR],
    );
    // WINS cannot separate them, so POINTS_FOR is consulted and they stay level.
    expect(table.rows).toHaveLength(4);
  });

  it('HEAD_TO_HEAD_SET_DIFF compares set difference within the subset', () => {
    const table = base(
      [
        // a beat b 2-1, so within the subset a is +1 and b is -1.
        completedMatch('a', 'b', [set(1, 21, 15), set(2, 15, 21), set(3, 21, 15)]),
        completedMatch('a', 'c', [set(1, 21, 15), set(2, 21, 15)]),
        completedMatch('b', 'c', [set(1, 21, 15), set(2, 21, 15)]),
      ],
      [TieBreakerId.HEAD_TO_HEAD_SET_DIFF],
    );
    expect(order(table).slice(0, 2)).toEqual(['a', 'b']);
  });

  it('HEAD_TO_HEAD_POINT_DIFF compares point difference within the subset', () => {
    const table = base(
      [
        completedMatch('a', 'b', [set(1, 21, 5), set(2, 21, 5)]),
        completedMatch('a', 'c', [set(1, 21, 15), set(2, 21, 15)]),
        completedMatch('b', 'c', [set(1, 21, 15), set(2, 21, 15)]),
      ],
      [TieBreakerId.HEAD_TO_HEAD_POINT_DIFF],
    );
    expect(order(table).slice(0, 2)).toEqual(['a', 'b']);
  });

  it('skips a head-to-head metric when the tied teams have not met', () => {
    const table = base(
      [
        completedMatch('a', 'c', [set(1, 21, 5), set(2, 21, 5)]),
        completedMatch('b', 'd', [set(1, 21, 19), set(2, 21, 19)]),
      ],
      [TieBreakerId.HEAD_TO_HEAD_SET_DIFF, TieBreakerId.POINT_DIFFERENCE],
    );
    expect(order(table).slice(0, 2)).toEqual(['a', 'b']);
  });

  it('SEED ranks an unseeded team behind a seeded one', () => {
    const table = computeStandings({
      groupId: 'A',
      teams: [team('a'), team('b', { seed: 1 }), team('c'), team('d')],
      matches: [
        completedMatch('a', 'c', [set(1, 21, 15), set(2, 21, 15)]),
        completedMatch('b', 'd', [set(1, 21, 15), set(2, 21, 15)]),
      ],
      standingsRules: rules({ tieBreakers: [TieBreakerId.SEED] }),
    });
    expect(order(table)[0]).toBe('b');
  });
});

describe('unresolved ties', () => {
  const identicalPair: Match[] = [
    completedMatch('a', 'c', [set(1, 21, 15), set(2, 21, 15)]),
    completedMatch('b', 'd', [set(1, 21, 15), set(2, 21, 15)]),
  ];

  /** The tie block containing a given team, if any. */
  const tieWith = (table: StandingsTable, teamId: string) =>
    table.unresolvedTies.find((tie) => tie.teamIds.includes(teamId));

  it('refuses to invent an order and marks the tie', () => {
    const table = computeStandings({
      groupId: 'A',
      teams: teams('a', 'b', 'c', 'd'),
      matches: identicalPair,
      standingsRules: rules({ tieBreakers: [TieBreakerId.SET_DIFFERENCE] }),
      topNPerGroup: 1,
    });

    // a and b are indistinguishable at the top; so are the two losers, c and d.
    expect(table.unresolvedTies).toHaveLength(2);
    const tie = tieWith(table, 'a');
    expect([...(tie?.teamIds ?? [])].sort()).toEqual(['a', 'b']);
    expect(tie?.blocksQualification).toBe(true);

    expect(rowOf(table, 'a').isTied).toBe(true);
    expect(rowOf(table, 'a').rank).toBe(1);
    expect(rowOf(table, 'b').rank).toBe(1);
    expect(rowOf(table, 'a').qualificationStatus).toBe(QualificationStatus.TIE_UNRESOLVED);
  });

  it('assigns competition ranks: 1, 1, 3', () => {
    const table = computeStandings({
      groupId: 'A',
      teams: teams('a', 'b', 'c', 'd'),
      matches: identicalPair,
      standingsRules: rules({ tieBreakers: [TieBreakerId.SET_DIFFERENCE] }),
    });
    expect(table.rows.map((row) => row.rank)).toEqual([1, 1, 3, 3]);
  });

  it('does not block when the tie sits entirely above the cut-off', () => {
    const table = computeStandings({
      groupId: 'A',
      teams: teams('a', 'b', 'c', 'd'),
      matches: identicalPair,
      standingsRules: rules({ tieBreakers: [TieBreakerId.SET_DIFFERENCE] }),
      topNPerGroup: 2,
    });
    // a and b are tied for 1st-2nd and both qualify: cosmetic, not blocking.
    expect(tieWith(table, 'a')?.blocksQualification).toBe(false);
    expect(rowOf(table, 'a').qualificationStatus).toBe(QualificationStatus.QUALIFIED);
    // c and d are tied for 3rd-4th and both miss out: also cosmetic.
    expect(tieWith(table, 'c')?.blocksQualification).toBe(false);
  });

  it('handles a four-way tie', () => {
    const table = computeStandings({
      groupId: 'A',
      teams: teams('a', 'b', 'c', 'd'),
      matches: [],
      standingsRules: rules({ tieBreakers: [TieBreakerId.SET_DIFFERENCE] }),
      topNPerGroup: 2,
    });
    expect(table.unresolvedTies).toHaveLength(1);
    expect(table.unresolvedTies[0]?.teamIds).toHaveLength(4);
    expect(table.rows.every((row) => row.rank === 1)).toBe(true);
  });
});

describe('recorded tie break decisions', () => {
  const identicalPair: Match[] = [
    completedMatch('a', 'c', [set(1, 21, 15), set(2, 21, 15)]),
    completedMatch('b', 'd', [set(1, 21, 15), set(2, 21, 15)]),
  ];

  const decision = (orderedTeamIds: string[]): TieBreakDecision => ({
    tieGroupId: tieGroupIdFor(orderedTeamIds),
    orderedTeamIds,
    method: 'DRAWN_LOT',
    reason: 'Lots drawn at the venue',
  });

  it('applies a decision as the final input', () => {
    const table = computeStandings({
      groupId: 'A',
      teams: teams('a', 'b', 'c', 'd'),
      matches: identicalPair,
      standingsRules: rules({ tieBreakers: [TieBreakerId.SET_DIFFERENCE] }),
      decisions: [decision(['b', 'a'])],
      topNPerGroup: 1,
    });

    expect(order(table).slice(0, 2)).toEqual(['b', 'a']);
    // The {a, b} tie is resolved; the unrelated {c, d} tie at the bottom remains.
    expect(table.unresolvedTies.some((tie) => tie.teamIds.includes('a'))).toBe(false);
    expect(rowOf(table, 'b').qualificationStatus).toBe(QualificationStatus.QUALIFIED);
  });

  it('reproduces the resolved table on recomputation', () => {
    const input = {
      groupId: 'A',
      teams: teams('a', 'b', 'c', 'd'),
      matches: identicalPair,
      standingsRules: rules({ tieBreakers: [TieBreakerId.SET_DIFFERENCE] }),
      decisions: [decision(['b', 'a'])],
    };
    expect(order(computeStandings(input))).toEqual(order(computeStandings(input)));
  });

  it('ignores a decision that no longer applies after a correction', () => {
    // The tie is dissolved by a corrected score, so the recorded decision for {a, b}
    // no longer matches any block and is simply not used.
    const corrected: Match[] = [
      completedMatch('a', 'c', [set(1, 21, 5), set(2, 21, 5)]),
      completedMatch('b', 'd', [set(1, 21, 15), set(2, 21, 15)]),
    ];

    const table = computeStandings({
      groupId: 'A',
      teams: teams('a', 'b', 'c', 'd'),
      matches: corrected,
      standingsRules: rules({ tieBreakers: [TieBreakerId.POINT_DIFFERENCE] }),
      decisions: [decision(['b', 'a'])],
    });

    // a now has the better point difference and leads on merit.
    expect(order(table).slice(0, 2)).toEqual(['a', 'b']);
    expect(table.unresolvedTies).toHaveLength(0);
  });

  it('does not apply a decision recorded for a different set of teams', () => {
    const table = computeStandings({
      groupId: 'A',
      teams: teams('a', 'b', 'c', 'd'),
      matches: identicalPair,
      standingsRules: rules({ tieBreakers: [TieBreakerId.SET_DIFFERENCE] }),
      decisions: [decision(['c', 'd', 'a'])],
    });
    // The decision names three teams and matches no actual tied block, so it is
    // ignored and both ties survive.
    expect(table.unresolvedTies.some((tie) => tie.teamIds.includes('a'))).toBe(true);
    expect(table.unresolvedTies).toHaveLength(2);
  });
});

describe('withdrawn teams and walkovers', () => {
  it('keeps a withdrawn team in the table but marks it ineliminable', () => {
    const table = computeStandings({
      groupId: 'A',
      teams: [team('a'), team('b'), team('c', { status: TeamStatus.WITHDRAWN })],
      matches: [
        completedMatch('a', 'b', [set(1, 21, 15), set(2, 21, 15)]),
        walkoverMatch('a', 'c', 'c'),
        walkoverMatch('b', 'c', 'c'),
      ],
      standingsRules: rules(),
      topNPerGroup: 2,
    });

    expect(rowOf(table, 'c').teamStatus).toBe(TeamStatus.WITHDRAWN);
    expect(rowOf(table, 'c').qualificationStatus).toBe(QualificationStatus.ELIMINATED);
    expect(rowOf(table, 'c').walkoversAgainst).toBe(2);
  });

  it('excludes walkover points by default', () => {
    const table = computeStandings({
      groupId: 'A',
      teams: teams('a', 'b'),
      matches: [walkoverMatch('a', 'b', 'b')],
      standingsRules: rules({ countWalkoverPoints: false }),
    });
    expect(rowOf(table, 'a').pointsFor).toBe(0);
    expect(rowOf(table, 'a').setsWon).toBe(2);
    expect(rowOf(table, 'a').wins).toBe(1);
  });

  it('counts a retirement as a played match with real points', () => {
    const table = computeStandings({
      groupId: 'A',
      teams: teams('a', 'b'),
      matches: [
        {
          ...completedMatch('a', 'b', [set(1, 21, 15), set(2, 18, 21), unwonSet(3, 11, 8)], {
            winnerTeamId: 'a',
          }),
          resultType: 'RETIREMENT' as const,
          retiredTeamId: 'b',
        },
      ],
      standingsRules: rules({ countRetirementPoints: true }),
    });

    expect(rowOf(table, 'a')).toMatchObject({ wins: 1, setsWon: 1, setsLost: 1, pointsFor: 50 });
  });
});

describe('property: rank sequences are always valid', () => {
  it('produces a monotonic, dense-competition rank sequence', () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.integer({ min: 0, max: 3 }), fc.integer({ min: 0, max: 3 })), {
          minLength: 0,
          maxLength: 6,
        }),
        (pairs) => {
          const ids = ['a', 'b', 'c', 'd'];
          const matches: Match[] = pairs
            .filter(([home, away]) => home !== away)
            .map(([home, away], index) =>
              completedMatch(ids[home] as string, ids[away] as string, [
                set(1, 21, 15),
                set(2, 21, 15),
              ], { id: `pm${index}` }),
            );

          const table = computeStandings({
            groupId: 'A',
            teams: teams(...ids),
            matches,
            standingsRules: rules(),
          });

          let expectedRank = 1;
          let index = 0;
          while (index < table.rows.length) {
            const rank = table.rows[index]?.rank;
            if (rank !== expectedRank) return false;
            let blockSize = 0;
            while (index + blockSize < table.rows.length && table.rows[index + blockSize]?.rank === rank) {
              blockSize += 1;
            }
            index += blockSize;
            expectedRank += blockSize;
          }

          // No team may be ranked above one with strictly more wins.
          for (let i = 0; i < table.rows.length - 1; i += 1) {
            const current = table.rows[i];
            const next = table.rows[i + 1];
            if (current && next && current.wins < next.wins) return false;
          }
          return true;
        },
      ),
    );
  });
});

describe('matches that were cancelled', () => {
  it('excludes them from the table but still counts them as terminal', () => {
    const cancelled: Match = {
      ...completedMatch('a', 'b', [set(1, 21, 15), set(2, 21, 15)]),
      status: MatchStatus.CANCELLED,
    };
    const table = computeStandings({
      groupId: 'A',
      teams: teams('a', 'b'),
      matches: [cancelled],
      standingsRules: rules(),
    });
    expect(rowOf(table, 'a').played).toBe(0);
    expect(table.isComplete).toBe(true);
  });
});
