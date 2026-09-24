import type { StandingsRules, TieBreakerId } from '../config/tournament-configuration.js';
import type { Match, Team, TeamId, TieBreakDecision } from '../types/entities.js';
import type { QualificationStatus, TeamStatus } from '../types/enums.js';
import type { SeededRng } from '../support/seeded-rng.js';

/** Raw accumulated totals for one team, before ranking. */
export interface StandingsTotals {
  readonly teamId: TeamId;
  readonly played: number;
  readonly wins: number;
  readonly losses: number;
  readonly setsWon: number;
  readonly setsLost: number;
  readonly pointsFor: number;
  readonly pointsAgainst: number;
  readonly matchPoints: number;
  readonly walkoversAgainst: number;
}

/** One ranked row of a standings table. */
export interface StandingsRow extends StandingsTotals {
  readonly rank: number;
  readonly setDifference: number;
  readonly pointDifference: number;
  readonly isTied: boolean;
  /** Shared by every team in an unresolved tie; `null` when the row is not tied. */
  readonly tieGroupId: string | null;
  readonly qualificationStatus: QualificationStatus;
  readonly teamStatus: TeamStatus;
}

/** An unresolved tie the engine refused to break. */
export interface UnresolvedTie {
  readonly tieGroupId: string;
  readonly teamIds: readonly TeamId[];
  /** The rank every team in the tie shares. */
  readonly rank: number;
  /** True when the tie spans the qualification cut-off and therefore blocks progress. */
  readonly blocksQualification: boolean;
}

export interface StandingsTable {
  readonly groupId: string;
  readonly rows: readonly StandingsRow[];
  readonly unresolvedTies: readonly UnresolvedTie[];
  /** True when every match in the group has reached a terminal state. */
  readonly isComplete: boolean;
}

export interface StandingsInput {
  readonly groupId: string;
  /** Every team in the group, including withdrawn ones (they still appear in the table). */
  readonly teams: readonly Team[];
  /** Matches belonging to this group only. */
  readonly matches: readonly Match[];
  readonly standingsRules: StandingsRules;
  /** Recorded manual resolutions. Inputs to the computation, not overrides of it. */
  readonly decisions?: readonly TieBreakDecision[];
  /** How many teams advance. Supplied so the table can mark qualification status. */
  readonly topNPerGroup?: number;
  /** Required only when the RANDOM_SEEDED tie breaker is configured. */
  readonly rng?: SeededRng;
}

/** Everything a tie breaker may look at. */
export interface TieBreakerContext {
  readonly totals: ReadonlyMap<TeamId, StandingsTotals>;
  readonly matches: readonly Match[];
  readonly standingsRules: StandingsRules;
  readonly teams: ReadonlyMap<TeamId, Team>;
  readonly rng?: SeededRng;
}

/**
 * The result of applying one tie breaker to one block.
 *
 * `separated: false` means "cannot distinguish" — a tie breaker never throws and
 * never guesses; the chain simply moves on.
 */
export type TieBreakerOutcome =
  | { readonly separated: true; readonly blocks: readonly (readonly TeamId[])[] }
  | { readonly separated: false };

export interface TieBreaker {
  readonly id: TieBreakerId;
  apply(block: readonly TeamId[], context: TieBreakerContext): TieBreakerOutcome;
}
