import {
  DEFAULT_EXAMPLE_CONFIGURATION,
  MatchResultType,
  MatchStatus,
  SetStatus,
  Side,
  TeamStatus,
  fixedClock,
} from '../../src/index.js';
import type {
  Clock,
  Match,
  MatchSet,
  ScoringRules,
  StandingsRules,
  Team,
} from '../../src/index.js';

/**
 * Test builders.
 *
 * These exist so that a test states only what it cares about. A scoring test should
 * not have to invent a stage id, and a standings test should not have to spell out
 * every set of every match.
 */

export const TEST_CLOCK: Clock = fixedClock('2026-09-20T09:00:00.000Z');

export const DEFAULT_SCORING: ScoringRules = DEFAULT_EXAMPLE_CONFIGURATION.scoring;
export const DEFAULT_STANDINGS: StandingsRules = DEFAULT_EXAMPLE_CONFIGURATION.standings;

export function team(id: string, overrides: Partial<Team> = {}): Team {
  return {
    id,
    displayName: id.toUpperCase(),
    status: TeamStatus.ACTIVE,
    ...overrides,
  };
}

export function teams(...ids: string[]): Team[] {
  return ids.map((id) => team(id));
}

/** A completed set, with its winner derived from the score. */
export function set(setNumber: number, homeScore: number, awayScore: number): MatchSet {
  return {
    setNumber,
    homeScore,
    awayScore,
    status: SetStatus.COMPLETED,
    winner: homeScore > awayScore ? Side.HOME : Side.AWAY,
  };
}

/** A set that was completed without being won — the interrupted set of a retirement. */
export function unwonSet(setNumber: number, homeScore: number, awayScore: number): MatchSet {
  return {
    setNumber,
    homeScore,
    awayScore,
    status: SetStatus.COMPLETED,
    winner: null,
  };
}

export interface MatchOptions {
  readonly id?: string;
  readonly stageId?: string;
  readonly groupId?: string;
  readonly roundNumber?: number;
  readonly scoringRules?: ScoringRules;
  readonly status?: MatchStatus;
  readonly resultType?: MatchResultType | null;
  readonly sets?: readonly MatchSet[];
  readonly winnerTeamId?: string | null;
  readonly walkoverAgainstTeamId?: string | null;
  readonly retiredTeamId?: string | null;
}

let matchCounter = 0;

/** A scheduled, unplayed match between two teams. */
export function scheduledMatch(
  homeTeamId: string,
  awayTeamId: string,
  options: MatchOptions = {},
): Match {
  matchCounter += 1;
  return {
    id: options.id ?? `m${matchCounter}`,
    stageId: options.stageId ?? 'stage-1',
    ...(options.groupId === undefined ? {} : { groupId: options.groupId }),
    roundNumber: options.roundNumber ?? 1,
    roundLabel: 'Round 1',
    homeTeamId,
    awayTeamId,
    status: options.status ?? MatchStatus.SCHEDULED,
    resultType: options.resultType ?? null,
    winnerTeamId: options.winnerTeamId ?? null,
    walkoverAgainstTeamId: options.walkoverAgainstTeamId ?? null,
    retiredTeamId: options.retiredTeamId ?? null,
    sets: options.sets ?? [],
    scoringRules: options.scoringRules ?? DEFAULT_SCORING,
  };
}

/**
 * A completed match with real sets. The winner is computed from the set tally rather
 * than supplied, so a fixture can never assert an impossible result.
 */
export function completedMatch(
  homeTeamId: string,
  awayTeamId: string,
  sets: readonly MatchSet[],
  options: MatchOptions = {},
): Match {
  let homeSets = 0;
  let awaySets = 0;
  for (const s of sets) {
    if (s.winner === Side.HOME) homeSets += 1;
    else if (s.winner === Side.AWAY) awaySets += 1;
  }

  return {
    ...scheduledMatch(homeTeamId, awayTeamId, options),
    status: MatchStatus.COMPLETED,
    resultType: options.resultType ?? MatchResultType.NORMAL,
    winnerTeamId:
      options.winnerTeamId !== undefined
        ? options.winnerTeamId
        : homeSets > awaySets
          ? homeTeamId
          : awayTeamId,
    sets,
  };
}

/** A match decided by walkover. No real sets are stored. */
export function walkoverMatch(
  homeTeamId: string,
  awayTeamId: string,
  walkoverAgainstTeamId: string,
  options: MatchOptions = {},
): Match {
  const winnerTeamId =
    walkoverAgainstTeamId === homeTeamId ? awayTeamId : homeTeamId;
  return {
    ...scheduledMatch(homeTeamId, awayTeamId, options),
    status: MatchStatus.COMPLETED,
    resultType: MatchResultType.WALKOVER,
    winnerTeamId,
    walkoverAgainstTeamId,
    sets: [],
  };
}

/** A match that started and ended in retirement. */
export function retirementMatch(
  homeTeamId: string,
  awayTeamId: string,
  retiredTeamId: string,
  sets: readonly MatchSet[],
  options: MatchOptions = {},
): Match {
  const winnerTeamId = retiredTeamId === homeTeamId ? awayTeamId : homeTeamId;
  return {
    ...scheduledMatch(homeTeamId, awayTeamId, options),
    status: MatchStatus.COMPLETED,
    resultType: MatchResultType.RETIREMENT,
    winnerTeamId,
    retiredTeamId,
    sets,
  };
}

/** Straight-sets win for the home side under the default 21-point rules. */
export function homeWin2to0(homeTeamId: string, awayTeamId: string, options: MatchOptions = {}): Match {
  return completedMatch(homeTeamId, awayTeamId, [set(1, 21, 15), set(2, 21, 17)], options);
}

/** Straight-sets win for the away side under the default 21-point rules. */
export function awayWin2to0(homeTeamId: string, awayTeamId: string, options: MatchOptions = {}): Match {
  return completedMatch(homeTeamId, awayTeamId, [set(1, 15, 21), set(2, 17, 21)], options);
}
