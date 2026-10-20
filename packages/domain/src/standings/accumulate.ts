import { relayContribution } from '../relay/contribution.js';
import type { StandingsRules } from '../config/tournament-configuration.js';
import { computeMatchContribution } from '../scoring/contribution.js';
import type { TeamContribution } from '../scoring/contribution.js';
import { MatchResultType, MatchStatus } from '../types/enums.js';
import type { Match, TeamId } from '../types/entities.js';
import type { StandingsTotals } from './types.js';

/**
 * Accumulation of match results into per-team totals.
 *
 * This module knows nothing about result types — `computeMatchContribution` has
 * already flattened every walkover and retirement policy into plain numbers
 * (scoring-rules.md §6).
 */

function emptyTotals(teamId: TeamId): StandingsTotals {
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

function add(
  totals: StandingsTotals,
  contribution: TeamContribution,
  rules: StandingsRules,
): StandingsTotals {
  return {
    teamId: totals.teamId,
    played: totals.played + contribution.played,
    wins: totals.wins + contribution.wins,
    losses: totals.losses + contribution.losses,
    setsWon: totals.setsWon + contribution.setsWon,
    setsLost: totals.setsLost + contribution.setsLost,
    pointsFor: totals.pointsFor + contribution.pointsFor,
    pointsAgainst: totals.pointsAgainst + contribution.pointsAgainst,
    matchPoints:
      totals.matchPoints +
      contribution.wins * rules.pointsPerWin +
      contribution.losses * rules.pointsPerLoss,
    walkoversAgainst: totals.walkoversAgainst + contribution.walkoversAgainst,
  };
}

/**
 * Accumulates totals for the given teams over the given matches.
 *
 * Matches involving a team outside `teamIds` are ignored, which is what lets the same
 * function build both the full group table and a head-to-head mini-table.
 */
export function accumulate(
  teamIds: readonly TeamId[],
  matches: readonly Match[],
  rules: StandingsRules,
): Map<TeamId, StandingsTotals> {
  const totals = new Map<TeamId, StandingsTotals>();
  for (const teamId of teamIds) totals.set(teamId, emptyTotals(teamId));

  for (const match of matches) {
    const { homeTeamId, awayTeamId } = match;
    if (homeTeamId === null || awayTeamId === null) continue;

    const home = totals.get(homeTeamId);
    const away = totals.get(awayTeamId);
    // Both sides must be in scope, otherwise this match is outside the table being built.
    if (home === undefined || away === undefined) continue;

    const contribution = match.relayScore === undefined ? computeMatchContribution(match, rules) : relayContribution(match);
    totals.set(homeTeamId, add(home, contribution.home, rules));
    totals.set(awayTeamId, add(away, contribution.away, rules));
  }

  return totals;
}

/** A match that has reached a terminal state, whether or not it produced a result. */
export function isTerminal(match: Match): boolean {
  return match.status === MatchStatus.COMPLETED || match.status === MatchStatus.CANCELLED;
}

/** A match that contributes to the table: completed, with an attributable result. */
export function isCounted(match: Match): boolean {
  return (
    match.status === MatchStatus.COMPLETED &&
    match.resultType !== null &&
    match.resultType !== MatchResultType.NO_RESULT &&
    match.winnerTeamId !== null
  );
}

/** Counted matches played between two specific teams, in either direction. */
export function matchesBetween(
  matches: readonly Match[],
  teamA: TeamId,
  teamB: TeamId,
): Match[] {
  return matches.filter(
    (match) =>
      isCounted(match) &&
      ((match.homeTeamId === teamA && match.awayTeamId === teamB) ||
        (match.homeTeamId === teamB && match.awayTeamId === teamA)),
  );
}
