import { TournamentFormat } from '../types/enums.js';
import { RetirementPolicy, WalkoverPolicy } from './scoring-rules.js';
import {
  BracketSizePolicy,
  ByePolicy,
  DrawMethod,
  FixtureOrderingMethod,
  GroupSizePolicy,
  SeedingStrategy,
  TieBreakerId,
  UnresolvedTiePolicy,
} from './tournament-configuration.js';
import type { TournamentConfiguration } from './tournament-configuration.js';

/**
 * The default example configuration (tournament-rules.md §3).
 *
 * THIS IS AN EXAMPLE PAYLOAD, NOT BUSINESS LOGIC.
 *
 * It exists as a starting template for an organiser and as a realistic fixture for
 * tests. No engine branch may test for these values, and nothing here is privileged:
 * it is an ordinary `TournamentConfiguration` that happens to describe a 16-team
 * men's doubles event.
 *
 * Shape: 4 groups x 4 teams = 16 teams, top 2 advance = 8 qualifiers,
 * bracket of 8 (QF -> SF -> F), best of 3 to 21, win by 2, cap 30.
 */
export const DEFAULT_EXAMPLE_CONFIGURATION: TournamentConfiguration = {
  version: 1,
  format: TournamentFormat.GROUP_KNOCKOUT,
  groupStage: {
    enabled: true,
    groupCount: 4,
    teamsPerGroup: 4,
    matchesPerOpponent: 1,
    groupSizePolicy: GroupSizePolicy.BALANCED_REMAINDER,
    orderingMethod: FixtureOrderingMethod.CIRCLE,
  },
  qualification: {
    topNPerGroup: 2,
    includeBestThirds: false,
    bestThirdCount: 0,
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
    seedingStrategy: SeedingStrategy.CROSS_GROUP,
    thirdPlaceMatch: false,
    roundOverrides: [],
  },
  scoring: {
    bestOf: 3,
    pointsToWin: 21,
    winBy: 2,
    maxPoints: 30,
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
      TieBreakerId.POINTS_FOR,
    ],
    countWalkoverPoints: false,
    countRetirementPoints: true,
    unresolvedTiePolicy: UnresolvedTiePolicy.MANUAL_DECISION,
  },
  draw: {
    method: DrawMethod.RANDOM_SEEDED,
    useSeeds: true,
    seedCount: 4,
    separateSameClub: true,
  },
};
