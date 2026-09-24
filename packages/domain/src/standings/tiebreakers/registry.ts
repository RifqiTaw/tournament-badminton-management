import { TieBreakerId } from '../../config/tournament-configuration.js';
import { pairs, sorted } from '../../support/collections.js';
import type { TeamId } from '../../types/entities.js';
import { accumulate, matchesBetween } from '../accumulate.js';
import type {
  StandingsTotals,
  TieBreaker,
  TieBreakerContext,
  TieBreakerOutcome,
} from '../types.js';

/**
 * The tie breaker registry (standings-and-tiebreakers.md §4).
 *
 * Each tie breaker is a named, registered function. `StandingsRules.tieBreakers` is an
 * ordered list of these ids, so adding a new criterion never means touching the
 * sorting algorithm — which is the extension point tournament-rules.md §8 reserves.
 *
 * A tie breaker never throws. When it cannot distinguish the teams it returns
 * `{ separated: false }` and the chain moves on.
 */

const NOT_SEPARATED: TieBreakerOutcome = { separated: false };

/**
 * Builds an outcome from a numeric score where higher is better.
 * Returns `not separated` when every team scores the same.
 */
function byScoreDescending(
  block: readonly TeamId[],
  scoreOf: (teamId: TeamId) => number,
): TieBreakerOutcome {
  const scored = block.map((teamId) => ({ teamId, score: scoreOf(teamId) }));
  const ordered = sorted(scored, (a, b) => b.score - a.score);

  const blocks: TeamId[][] = [];
  let currentScore: number | null = null;
  for (const entry of ordered) {
    if (currentScore === null || entry.score !== currentScore) {
      blocks.push([entry.teamId]);
      currentScore = entry.score;
    } else {
      (blocks[blocks.length - 1] as TeamId[]).push(entry.teamId);
    }
  }

  return blocks.length > 1 ? { separated: true, blocks } : NOT_SEPARATED;
}

function totalsOf(context: TieBreakerContext, teamId: TeamId): StandingsTotals | undefined {
  return context.totals.get(teamId);
}

/** A ratio that treats "never lost" as the best possible value rather than a division by zero. */
function ratio(numerator: number, denominator: number): number {
  if (denominator === 0) return numerator === 0 ? 0 : Number.POSITIVE_INFINITY;
  return numerator / denominator;
}

function simple(
  id: TieBreakerId,
  scoreOf: (totals: StandingsTotals) => number,
): TieBreaker {
  return {
    id,
    apply: (block, context) =>
      byScoreDescending(block, (teamId) => {
        const totals = totalsOf(context, teamId);
        return totals === undefined ? 0 : scoreOf(totals);
      }),
  };
}

/**
 * Head-to-head (standings-and-tiebreakers.md §5).
 *
 * Builds a mini-table containing ONLY matches played between the teams in the block,
 * then ranks within it by wins, set difference, point difference.
 *
 * The mini-table is always scoped to the block this breaker receives — so when an
 * earlier criterion has already split a larger tie, the recomputation happens on the
 * sub-block, exactly as §5 rule 2 requires.
 */
function headToHeadMiniTable(
  block: readonly TeamId[],
  context: TieBreakerContext,
): Map<TeamId, StandingsTotals> | null {
  // If the tied teams have not all played each other, head-to-head is skipped
  // entirely: a partial mini-table is not a fair comparison (§5 rule 1).
  for (const [teamA, teamB] of pairs(block)) {
    if (matchesBetween(context.matches, teamA, teamB).length === 0) return null;
  }

  const internalMatches = context.matches.filter((match) => {
    const { homeTeamId, awayTeamId } = match;
    if (homeTeamId === null || awayTeamId === null) return false;
    return block.includes(homeTeamId) && block.includes(awayTeamId);
  });

  return accumulate(block, internalMatches, context.standingsRules);
}

const headToHead: TieBreaker = {
  id: TieBreakerId.HEAD_TO_HEAD,
  apply: (block, context) => {
    const mini = headToHeadMiniTable(block, context);
    if (mini === null) return NOT_SEPARATED;

    // Composite ordering inside the mini-table: wins, then set difference, then
    // point difference. Encoded as one comparator rather than three passes so that a
    // team ahead on wins is never overtaken on point difference.
    const ordered = sorted([...block], (a, b) => {
      const ta = mini.get(a);
      const tb = mini.get(b);
      if (ta === undefined || tb === undefined) return 0;
      if (tb.wins !== ta.wins) return tb.wins - ta.wins;
      const sdA = ta.setsWon - ta.setsLost;
      const sdB = tb.setsWon - tb.setsLost;
      if (sdB !== sdA) return sdB - sdA;
      const pdA = ta.pointsFor - ta.pointsAgainst;
      const pdB = tb.pointsFor - tb.pointsAgainst;
      return pdB - pdA;
    });

    const keyOf = (teamId: TeamId): string => {
      const totals = mini.get(teamId);
      if (totals === undefined) return 'x';
      return `${totals.wins}|${totals.setsWon - totals.setsLost}|${totals.pointsFor - totals.pointsAgainst}`;
    };

    const blocks: TeamId[][] = [];
    let currentKey: string | null = null;
    for (const teamId of ordered) {
      const key = keyOf(teamId);
      if (currentKey === null || key !== currentKey) {
        blocks.push([teamId]);
        currentKey = key;
      } else {
        (blocks[blocks.length - 1] as TeamId[]).push(teamId);
      }
    }

    // A circular head-to-head result is expected and normal, not an error (§5 rule 4).
    return blocks.length > 1 ? { separated: true, blocks } : NOT_SEPARATED;
  },
};

function headToHeadMetric(
  id: TieBreakerId,
  scoreOf: (totals: StandingsTotals) => number,
): TieBreaker {
  return {
    id,
    apply: (block, context) => {
      const mini = headToHeadMiniTable(block, context);
      if (mini === null) return NOT_SEPARATED;
      return byScoreDescending(block, (teamId) => {
        const totals = mini.get(teamId);
        return totals === undefined ? 0 : scoreOf(totals);
      });
    },
  };
}

/**
 * A seeded lot draw (ADR-009).
 *
 * Deterministic: it consumes the tournament's injected generator, so the result is
 * reproducible and auditable. It is a recorded lot draw, not an arbitrary sort, and
 * it is deliberately absent from the default chain — an organiser should choose it.
 */
const randomSeeded: TieBreaker = {
  id: TieBreakerId.RANDOM_SEEDED,
  apply: (block, context) => {
    if (context.rng === undefined) return NOT_SEPARATED;
    // Fork on the block's identity so the draw depends on who is tied, not on how
    // many generator calls happened to precede it.
    const rng = context.rng.fork(`tie:${[...block].sort().join('|')}`);
    const shuffled = rng.shuffle(block);
    return { separated: true, blocks: shuffled.map((teamId) => [teamId]) };
  },
};

const seedOrder: TieBreaker = {
  id: TieBreakerId.SEED,
  apply: (block, context) =>
    byScoreDescending(block, (teamId) => {
      const seed = context.teams.get(teamId)?.seed;
      // A lower seed number is better, so negate it. An unseeded team ranks last.
      return seed === undefined ? Number.NEGATIVE_INFINITY : -seed;
    }),
};

const TIE_BREAKERS: readonly TieBreaker[] = [
  headToHead,
  simple(TieBreakerId.WINS, (t) => t.wins),
  simple(TieBreakerId.MATCH_POINTS, (t) => t.matchPoints),
  simple(TieBreakerId.SET_DIFFERENCE, (t) => t.setsWon - t.setsLost),
  simple(TieBreakerId.SETS_WON, (t) => t.setsWon),
  simple(TieBreakerId.SET_RATIO, (t) => ratio(t.setsWon, t.setsLost)),
  simple(TieBreakerId.POINT_DIFFERENCE, (t) => t.pointsFor - t.pointsAgainst),
  simple(TieBreakerId.POINTS_FOR, (t) => t.pointsFor),
  simple(TieBreakerId.POINT_RATIO, (t) => ratio(t.pointsFor, t.pointsAgainst)),
  headToHeadMetric(TieBreakerId.HEAD_TO_HEAD_SET_DIFF, (t) => t.setsWon - t.setsLost),
  headToHeadMetric(
    TieBreakerId.HEAD_TO_HEAD_POINT_DIFF,
    (t) => t.pointsFor - t.pointsAgainst,
  ),
  // Fewer forfeits given is better, so negate.
  simple(TieBreakerId.FEWEST_WALKOVERS_AGAINST, (t) => -t.walkoversAgainst),
  seedOrder,
  randomSeeded,
];

const REGISTRY: ReadonlyMap<TieBreakerId, TieBreaker> = new Map(
  TIE_BREAKERS.map((breaker) => [breaker.id, breaker]),
);

export function getTieBreaker(id: TieBreakerId): TieBreaker | undefined {
  return REGISTRY.get(id);
}

export function registeredTieBreakerIds(): TieBreakerId[] {
  return [...REGISTRY.keys()];
}

/**
 * Comparators used for cross-group comparison, where a mini-table is meaningless.
 * Exposed separately so the qualification engine can reuse the same metric
 * definitions without going through the block-partitioning machinery.
 */
export function crossGroupMetric(
  id: TieBreakerId,
  totals: StandingsTotals,
  normalise: boolean,
): number | null {
  const divisor = normalise && totals.played > 0 ? totals.played : 1;
  switch (id) {
    case TieBreakerId.WINS:
      return totals.wins / divisor;
    case TieBreakerId.MATCH_POINTS:
      return totals.matchPoints / divisor;
    case TieBreakerId.SET_DIFFERENCE:
      return (totals.setsWon - totals.setsLost) / divisor;
    case TieBreakerId.SETS_WON:
      return totals.setsWon / divisor;
    case TieBreakerId.SET_RATIO:
      return ratio(totals.setsWon, totals.setsLost);
    case TieBreakerId.POINT_DIFFERENCE:
      return (totals.pointsFor - totals.pointsAgainst) / divisor;
    case TieBreakerId.POINTS_FOR:
      return totals.pointsFor / divisor;
    case TieBreakerId.POINT_RATIO:
      return ratio(totals.pointsFor, totals.pointsAgainst);
    case TieBreakerId.FEWEST_WALKOVERS_AGAINST:
      return -totals.walkoversAgainst;
    // Head-to-head is never valid across groups and is silently skipped (§7 rule 4).
    case TieBreakerId.HEAD_TO_HEAD:
    case TieBreakerId.HEAD_TO_HEAD_SET_DIFF:
    case TieBreakerId.HEAD_TO_HEAD_POINT_DIFF:
      return null;
    default:
      return null;
  }
}
