import type { TieBreakerId } from '../config/tournament-configuration.js';
import { sorted } from '../support/collections.js';
import { QualificationStatus, TeamStatus } from '../types/enums.js';
import type { Team, TeamId, TieBreakDecision } from '../types/entities.js';
import { accumulate, isTerminal } from './accumulate.js';
import { getTieBreaker } from './tiebreakers/registry.js';
import type {
  StandingsInput,
  StandingsRow,
  StandingsTable,
  StandingsTotals,
  TieBreakerContext,
  UnresolvedTie,
} from './types.js';

/**
 * Standings computation (standings-and-tiebreakers.md).
 *
 * Standings are derived data. This function is the whole source of truth for how a
 * table is built: same inputs, same output, always. Nothing is read from a cache and
 * nothing is written anywhere.
 */

/**
 * A stable identifier for a tied block, derived from its members.
 *
 * Deterministic by construction, so recomputing a table produces the same id and a
 * recorded `TieBreakDecision` can be matched back to the tie it resolved. If a score
 * correction dissolves the tie, the block's membership changes, the id changes, and
 * the stale decision simply stops applying (§6.1).
 */
export function tieGroupIdFor(teamIds: readonly TeamId[]): string {
  return `tie:${[...teamIds].sort().join('|')}`;
}

export function computeStandings(input: StandingsInput): StandingsTable {
  const { groupId, teams, matches, standingsRules } = input;
  const decisions = input.decisions ?? [];

  const teamIds = teams.map((team) => team.id);
  const totals = accumulate(teamIds, matches, standingsRules);

  const teamsById = new Map<TeamId, Team>(teams.map((team) => [team.id, team]));
  const context: TieBreakerContext = {
    totals,
    matches,
    standingsRules,
    teams: teamsById,
    ...(input.rng === undefined ? {} : { rng: input.rng }),
  };

  // Step 1-2: order by the primary criterion and partition into blocks of equal value.
  // The primary is wins, or match points when a non-unit point system is configured.
  const usesMatchPoints = standingsRules.pointsPerWin !== 1 || standingsRules.pointsPerLoss !== 0;
  const primaryOf = (teamId: TeamId): number => {
    const row = totals.get(teamId);
    if (row === undefined) return 0;
    return usesMatchPoints ? row.matchPoints : row.wins;
  };

  // A withdrawn or disqualified team whose results were all removed (the BWF group-stage
  // rule) has nothing to rank by. It goes below everyone, one row each, so it can never
  // share a rank with a real team or hold up the qualification cut-off.
  const hasNoResults = (teamId: TeamId): boolean =>
    (teamsById.get(teamId)?.status ?? TeamStatus.ACTIVE) !== TeamStatus.ACTIVE &&
    (totals.get(teamId)?.played ?? 0) === 0;
  const trailingTeamIds = teamIds.filter(hasNoResults);
  const rankedTeamIds = teamIds.filter((teamId) => !hasNoResults(teamId));

  const orderedByPrimary = sorted(rankedTeamIds, (a, b) => primaryOf(b) - primaryOf(a));
  const primaryBlocks: TeamId[][] = [];
  let currentPrimary: number | null = null;
  for (const teamId of orderedByPrimary) {
    const value = primaryOf(teamId);
    if (currentPrimary === null || value !== currentPrimary) {
      primaryBlocks.push([teamId]);
      currentPrimary = value;
    } else {
      (primaryBlocks[primaryBlocks.length - 1] as TeamId[]).push(teamId);
    }
  }

  // Step 3: resolve each block with the configured tie breaker chain.
  const resolved: TeamId[][] = [];
  for (const block of primaryBlocks) {
    resolved.push(...resolveBlock(block, 0, standingsRules.tieBreakers, context, decisions));
  }
  for (const teamId of trailingTeamIds) resolved.push([teamId]);

  // Step 4-5: assign ranks and mark any block that is still tied.
  const isComplete = matches.every(isTerminal);
  const topN = input.topNPerGroup;

  const rows: StandingsRow[] = [];
  const unresolvedTies: UnresolvedTie[] = [];
  let rank = 1;

  for (const block of resolved) {
    const tied = block.length > 1;
    const tieGroupId = tied ? tieGroupIdFor(block) : null;

    if (tied && tieGroupId !== null) {
      // A tie blocks progress only when it straddles the qualification cut-off. A tie
      // entirely above or below the line is cosmetic (§6.3).
      const blocksQualification =
        topN !== undefined && rank <= topN && rank + block.length - 1 > topN;

      unresolvedTies.push({
        tieGroupId,
        teamIds: [...block],
        rank,
        blocksQualification,
      });
    }

    for (const teamId of block) {
      const teamTotals = totals.get(teamId) ?? emptyTotalsFor(teamId);
      const team = teamsById.get(teamId);
      const teamStatus = team?.status ?? TeamStatus.ACTIVE;

      rows.push({
        ...teamTotals,
        rank,
        setDifference: teamTotals.setsWon - teamTotals.setsLost,
        pointDifference: teamTotals.pointsFor - teamTotals.pointsAgainst,
        isTied: tied,
        tieGroupId,
        teamStatus,
        qualificationStatus: qualificationStatusFor({
          rank,
          blockSize: block.length,
          isTied: tied,
          isComplete,
          topN,
          teamStatus,
        }),
      });
    }

    // Competition ranking: a block of 2 sharing rank 2 is followed by rank 4.
    rank += block.length;
  }

  return { groupId, rows, unresolvedTies, isComplete };
}

function emptyTotalsFor(teamId: TeamId): StandingsTotals {
  return {
    teamId,
    played: 0,
    wins: 0,
    losses: 0,
    setsWon: 0,
    setsLost: 0,
    pointsFor: 0,
    pointsAgainst: 0,
    matchPoints: 0,
    walkoversAgainst: 0,
  };
}

function qualificationStatusFor(args: {
  rank: number;
  blockSize: number;
  isTied: boolean;
  isComplete: boolean;
  topN: number | undefined;
  teamStatus: TeamStatus;
}): QualificationStatus {
  const { rank, blockSize, isTied, isComplete, topN, teamStatus } = args;

  if (topN === undefined || !isComplete) return QualificationStatus.UNDECIDED;

  // A withdrawn or disqualified team stays in the table but cannot advance
  // (tournament-lifecycle.md §8.1).
  if (teamStatus !== TeamStatus.ACTIVE) return QualificationStatus.ELIMINATED;

  if (isTied && rank <= topN && rank + blockSize - 1 > topN) {
    return QualificationStatus.TIE_UNRESOLVED;
  }

  return rank <= topN ? QualificationStatus.QUALIFIED : QualificationStatus.ELIMINATED;
}

/**
 * Resolves one tied block into an ordered list of sub-blocks.
 *
 * Each returned sub-block holds teams that remain mutually tied. A fully resolved
 * block yields one singleton per team.
 *
 * Two properties this implementation exists to get right:
 *
 *   1. Tie breakers apply ONLY within a tied block, never across the whole table, so
 *      a team with more wins is never overtaken on point difference.
 *   2. After a tie breaker separates a block, each sub-block continues with the NEXT
 *      tie breaker, applied to that sub-block alone (§3). Head-to-head breakers
 *      always rebuild their mini-table from the block they are handed, which is what
 *      §5 rule 2 means by recomputation.
 */
function resolveBlock(
  block: readonly TeamId[],
  breakerIndex: number,
  breakers: readonly TieBreakerId[],
  context: TieBreakerContext,
  decisions: readonly TieBreakDecision[],
): TeamId[][] {
  if (block.length <= 1) return [[...block]];

  if (breakerIndex >= breakers.length) {
    // The chain is exhausted. A recorded admin decision is the last input consulted —
    // it is an input to the computation, not an override of its result.
    const decision = findApplicableDecision(block, decisions);
    if (decision !== undefined) {
      return decision.orderedTeamIds.map((teamId) => [teamId]);
    }
    // Otherwise the engine refuses to invent an order (§6).
    return [[...block]];
  }

  const breakerId = breakers[breakerIndex] as TieBreakerId;
  const breaker = getTieBreaker(breakerId);

  // An unknown id is rejected at configuration time; if one reaches here, skipping it
  // is safer than inventing an ordering.
  if (breaker === undefined) {
    return resolveBlock(block, breakerIndex + 1, breakers, context, decisions);
  }

  const outcome = breaker.apply(block, context);
  if (!outcome.separated) {
    return resolveBlock(block, breakerIndex + 1, breakers, context, decisions);
  }

  const result: TeamId[][] = [];
  for (const subBlock of outcome.blocks) {
    result.push(...resolveBlock(subBlock, breakerIndex + 1, breakers, context, decisions));
  }
  return result;
}

/**
 * Finds a decision that resolves exactly this block.
 *
 * The match must be exact: a decision recorded for {A, B, C} does not resolve a
 * later {A, B} tie, because the circumstances that produced it no longer hold.
 */
export function findApplicableDecision(
  block: readonly TeamId[],
  decisions: readonly TieBreakDecision[],
): TieBreakDecision | undefined {
  const target = tieGroupIdFor(block);
  return decisions.find((decision) => {
    if (decision.tieGroupId !== target) return false;
    if (decision.orderedTeamIds.length !== block.length) return false;
    return tieGroupIdFor(decision.orderedTeamIds) === target;
  });
}
