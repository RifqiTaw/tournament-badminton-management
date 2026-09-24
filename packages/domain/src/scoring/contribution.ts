import { RetirementPolicy, WalkoverPolicy, setsToWin } from '../config/scoring-rules.js';
import type { ScoringRules } from '../config/scoring-rules.js';
import type { StandingsRules } from '../config/tournament-configuration.js';
import { MatchResultType, MatchStatus, Side } from '../types/enums.js';
import type { Match } from '../types/entities.js';
import { countWonSets } from './match-outcome.js';

/**
 * The bridge between a match and the standings table (scoring-rules.md §6).
 *
 * `computeMatchContribution` turns one match — whatever its `resultType` — into the
 * per-team tuple that the standings calculator sums.
 *
 * ALL walkover and retirement policy branching lives in this one function. That is
 * what keeps the standings code ignorant of result types, and it is the reason a new
 * terminal outcome can be added without touching the ranking algorithm.
 */

export interface TeamContribution {
  readonly played: number;
  readonly wins: number;
  readonly losses: number;
  readonly setsWon: number;
  readonly setsLost: number;
  readonly pointsFor: number;
  readonly pointsAgainst: number;
  /** Matches this team forfeited. Feeds the FEWEST_WALKOVERS_AGAINST tie breaker. */
  readonly walkoversAgainst: number;
}

export interface MatchContribution {
  readonly home: TeamContribution;
  readonly away: TeamContribution;
}

const ZERO: TeamContribution = {
  played: 0,
  wins: 0,
  losses: 0,
  setsWon: 0,
  setsLost: 0,
  pointsFor: 0,
  pointsAgainst: 0,
  walkoversAgainst: 0,
};

export const EMPTY_CONTRIBUTION: MatchContribution = { home: ZERO, away: ZERO };

/** Raw rally-point totals across every stored set, including an interrupted one. */
export function sumSetPoints(match: Match): { home: number; away: number } {
  let home = 0;
  let away = 0;
  for (const set of match.sets) {
    home += set.homeScore;
    away += set.awayScore;
  }
  return { home, away };
}

/** Which side won, derived from ids rather than trusted from a flag. */
function winningSide(match: Match): Side | null {
  if (match.winnerTeamId === null) return null;
  if (match.winnerTeamId === match.homeTeamId) return Side.HOME;
  if (match.winnerTeamId === match.awayTeamId) return Side.AWAY;
  return null;
}

function build(
  winner: Side,
  tally: { winnerSets: number; loserSets: number },
  points: { winnerPoints: number; loserPoints: number },
  walkoverAgainst: Side | null,
): MatchContribution {
  const winnerSide: TeamContribution = {
    played: 1,
    wins: 1,
    losses: 0,
    setsWon: tally.winnerSets,
    setsLost: tally.loserSets,
    pointsFor: points.winnerPoints,
    pointsAgainst: points.loserPoints,
    walkoversAgainst: walkoverAgainst === winner ? 1 : 0,
  };
  const loser = winner === Side.HOME ? Side.AWAY : Side.HOME;
  const loserSide: TeamContribution = {
    played: 1,
    wins: 0,
    losses: 1,
    setsWon: tally.loserSets,
    setsLost: tally.winnerSets,
    pointsFor: points.loserPoints,
    pointsAgainst: points.winnerPoints,
    walkoversAgainst: walkoverAgainst === loser ? 1 : 0,
  };

  return winner === Side.HOME
    ? { home: winnerSide, away: loserSide }
    : { home: loserSide, away: winnerSide };
}

/**
 * Computes the standings contribution of a single match.
 *
 * Scoring rules are read from the match's own frozen snapshot rather than passed in
 * separately — a match is always scored under the rules it was created with (ADR-004),
 * and taking them from anywhere else would make it possible to apply the wrong ones.
 */
export function computeMatchContribution(
  match: Match,
  standingsRules: StandingsRules,
): MatchContribution {
  // Only terminal, counted results contribute. A cancelled or unplayed match does not
  // exist as far as the table is concerned.
  if (match.status !== MatchStatus.COMPLETED) return EMPTY_CONTRIBUTION;
  if (match.homeTeamId === null || match.awayTeamId === null) return EMPTY_CONTRIBUTION;

  // NO_RESULT is the one terminal state with no winner: it counts as played for
  // neither team (scoring-rules.md §5.4).
  if (match.resultType === MatchResultType.NO_RESULT) return EMPTY_CONTRIBUTION;

  const winner = winningSide(match);
  if (winner === null) return EMPTY_CONTRIBUTION;

  const rules = match.scoringRules;

  switch (match.resultType) {
    case MatchResultType.NORMAL:
      return contributeNormal(match, winner);

    case MatchResultType.WALKOVER:
      return contributeWalkover(winner, rules, standingsRules);

    // A disqualification is scored exactly like a retirement: whatever was played
    // stands (scoring-rules.md §5.3). It stays a distinct result type so reports and
    // sanctions can tell them apart.
    case MatchResultType.RETIREMENT:
    case MatchResultType.DISQUALIFICATION:
      return contributeRetirement(match, winner, rules, standingsRules);

    default:
      return EMPTY_CONTRIBUTION;
  }
}

function contributeNormal(match: Match, winner: Side): MatchContribution {
  const sets = countWonSets(match.sets);
  const points = sumSetPoints(match);
  const winnerIsHome = winner === Side.HOME;

  return build(
    winner,
    {
      winnerSets: winnerIsHome ? sets.home : sets.away,
      loserSets: winnerIsHome ? sets.away : sets.home,
    },
    {
      winnerPoints: winnerIsHome ? points.home : points.away,
      loserPoints: winnerIsHome ? points.away : points.home,
    },
    null,
  );
}

function contributeWalkover(
  winner: Side,
  rules: ScoringRules,
  standingsRules: StandingsRules,
): MatchContribution {
  const forfeitingSide: Side = winner === Side.HOME ? Side.AWAY : Side.HOME;
  const target = setsToWin(rules);

  switch (rules.walkoverPolicy) {
    case WalkoverPolicy.CREDIT_MINIMUM_WIN:
      // The win and the set tally are credited; rally points are not. This is the
      // default because a synthetic scoreline would let an uncontested match dominate
      // point-difference tie breakers (ADR-016).
      return build(
        winner,
        { winnerSets: target, loserSets: 0 },
        { winnerPoints: 0, loserPoints: 0 },
        forfeitingSide,
      );

    case WalkoverPolicy.CREDIT_FULL_SCORE: {
      // Synthetic maximum scoreline: `pointsToWin` - 0 for each set needed to win.
      const countPoints = standingsRules.countWalkoverPoints;
      return build(
        winner,
        { winnerSets: target, loserSets: 0 },
        {
          winnerPoints: countPoints ? rules.pointsToWin * target : 0,
          loserPoints: 0,
        },
        forfeitingSide,
      );
    }

    case WalkoverPolicy.NO_CREDIT:
      return build(
        winner,
        { winnerSets: 0, loserSets: 0 },
        { winnerPoints: 0, loserPoints: 0 },
        forfeitingSide,
      );

    default:
      return EMPTY_CONTRIBUTION;
  }
}

function contributeRetirement(
  match: Match,
  winner: Side,
  rules: ScoringRules,
  standingsRules: StandingsRules,
): MatchContribution {
  if (rules.retirementPolicy === RetirementPolicy.TREAT_AS_WALKOVER) {
    return contributeWalkover(winner, rules, standingsRules);
  }

  const sets = countWonSets(match.sets);
  const points = sumSetPoints(match);
  const winnerIsHome = winner === Side.HOME;
  const countPoints = standingsRules.countRetirementPoints;

  let winnerSets = winnerIsHome ? sets.home : sets.away;
  const loserSets = winnerIsHome ? sets.away : sets.home;

  if (rules.retirementPolicy === RetirementPolicy.AWARD_REMAINING_SETS) {
    winnerSets = Math.max(winnerSets, setsToWin(rules));
  }

  return build(
    winner,
    { winnerSets, loserSets },
    {
      winnerPoints: countPoints ? (winnerIsHome ? points.home : points.away) : 0,
      loserPoints: countPoints ? (winnerIsHome ? points.away : points.home) : 0,
    },
    null,
  );
}
