/**
 * Closed enumerations from domain-model.md §3.
 *
 * Declared as const objects rather than TypeScript `enum` so they erase to plain
 * strings — the engine's output must be trivially serialisable by the layers above it.
 */

export const TournamentStatus = {
  DRAFT: 'DRAFT',
  REGISTRATION_OPEN: 'REGISTRATION_OPEN',
  REGISTRATION_CLOSED: 'REGISTRATION_CLOSED',
  IN_PROGRESS: 'IN_PROGRESS',
  COMPLETED: 'COMPLETED',
  CANCELLED: 'CANCELLED',
} as const;
export type TournamentStatus = (typeof TournamentStatus)[keyof typeof TournamentStatus];

export const CategoryStatus = {
  DRAFT: 'DRAFT',
  REGISTRATION: 'REGISTRATION',
  DRAW_COMPLETE: 'DRAW_COMPLETE',
  GROUP_STAGE: 'GROUP_STAGE',
  KNOCKOUT_STAGE: 'KNOCKOUT_STAGE',
  COMPLETED: 'COMPLETED',
} as const;
export type CategoryStatus = (typeof CategoryStatus)[keyof typeof CategoryStatus];

export const Discipline = {
  SINGLES: 'SINGLES',
  DOUBLES: 'DOUBLES',
  /** Three a side. Only a relay segment can be played this way; categories and tie rubbers cannot. */
  TRIPLES: 'TRIPLES',
} as const;
export type Discipline = (typeof Discipline)[keyof typeof Discipline];

/** Who may play a rubber of a TEAM tie; a rubber without one is open to anyone. */
export const RubberGender = {
  MALE: 'MALE',
  FEMALE: 'FEMALE',
  /** One man and one woman; doubles only. */
  MIXED: 'MIXED',
} as const;
export type RubberGender = (typeof RubberGender)[keyof typeof RubberGender];

/**
 * A category's competition mode (Phase 12.2, tournament-rules.md §3).
 *
 * `TEAM` is declared here but not yet operational: no roster, registration, draw, or
 * match-creation support exists for it. The application layer refuses those operations
 * for a `TEAM` category until a later phase builds them.
 */
export const CompetitionMode = {
  INDIVIDUAL: 'INDIVIDUAL',
  TEAM: 'TEAM',
} as const;
export type CompetitionMode = (typeof CompetitionMode)[keyof typeof CompetitionMode];

/** How a TEAM category's squads meet. Only NORMAL is operational (Phase 12.5). */
export const TeamMatchFormat = {
  /** A tie of independent singles/doubles rubbers; the squad winning a majority wins. */
  NORMAL: 'NORMAL',
  /** One continuous contest of doubles segments with cumulative checkpoints. */
  RELAY: 'RELAY',
} as const;
export type TeamMatchFormat = (typeof TeamMatchFormat)[keyof typeof TeamMatchFormat];

/**
 * What a persisted match row represents. `TIE` and `RUBBER` exist only in TEAM NORMAL
 * categories: the tie is the parent that occupies the group fixture or bracket slot,
 * and each rubber is an ordinary scored match that belongs to it.
 */
export const MatchKind = {
  SINGLE: 'SINGLE',
  TIE: 'TIE',
  RUBBER: 'RUBBER',
} as const;
export type MatchKind = (typeof MatchKind)[keyof typeof MatchKind];

export const TournamentFormat = {
  GROUP_KNOCKOUT: 'GROUP_KNOCKOUT',
  SINGLE_ELIMINATION: 'SINGLE_ELIMINATION',
} as const;
export type TournamentFormat = (typeof TournamentFormat)[keyof typeof TournamentFormat];

export const StageType = {
  GROUP: 'GROUP',
  KNOCKOUT: 'KNOCKOUT',
} as const;
export type StageType = (typeof StageType)[keyof typeof StageType];

export const StageStatus = {
  PENDING: 'PENDING',
  ACTIVE: 'ACTIVE',
  COMPLETED: 'COMPLETED',
} as const;
export type StageStatus = (typeof StageStatus)[keyof typeof StageStatus];

export const GroupStatus = {
  PENDING: 'PENDING',
  IN_PROGRESS: 'IN_PROGRESS',
  COMPLETED: 'COMPLETED',
} as const;
export type GroupStatus = (typeof GroupStatus)[keyof typeof GroupStatus];

export const TeamStatus = {
  ACTIVE: 'ACTIVE',
  WITHDRAWN: 'WITHDRAWN',
  DISQUALIFIED: 'DISQUALIFIED',
} as const;
export type TeamStatus = (typeof TeamStatus)[keyof typeof TeamStatus];

export const MatchStatus = {
  SCHEDULED: 'SCHEDULED',
  READY: 'READY',
  IN_PROGRESS: 'IN_PROGRESS',
  COMPLETED: 'COMPLETED',
  CANCELLED: 'CANCELLED',
} as const;
export type MatchStatus = (typeof MatchStatus)[keyof typeof MatchStatus];

export const MatchResultType = {
  NORMAL: 'NORMAL',
  WALKOVER: 'WALKOVER',
  RETIREMENT: 'RETIREMENT',
  DISQUALIFICATION: 'DISQUALIFICATION',
  NO_RESULT: 'NO_RESULT',
} as const;
export type MatchResultType = (typeof MatchResultType)[keyof typeof MatchResultType];

export const SetStatus = {
  IN_PROGRESS: 'IN_PROGRESS',
  COMPLETED: 'COMPLETED',
} as const;
export type SetStatus = (typeof SetStatus)[keyof typeof SetStatus];

export const SlotSourceType = {
  QUALIFIER: 'QUALIFIER',
  BYE: 'BYE',
  WINNER_OF: 'WINNER_OF',
  LOSER_OF: 'LOSER_OF',
} as const;
export type SlotSourceType = (typeof SlotSourceType)[keyof typeof SlotSourceType];

export const AssignmentMethod = {
  RANDOM: 'RANDOM',
  SEEDED: 'SEEDED',
  MANUAL: 'MANUAL',
  REPLACEMENT: 'REPLACEMENT',
} as const;
export type AssignmentMethod = (typeof AssignmentMethod)[keyof typeof AssignmentMethod];

export const QualificationStatus = {
  QUALIFIED: 'QUALIFIED',
  ELIMINATED: 'ELIMINATED',
  UNDECIDED: 'UNDECIDED',
  TIE_UNRESOLVED: 'TIE_UNRESOLVED',
} as const;
export type QualificationStatus =
  (typeof QualificationStatus)[keyof typeof QualificationStatus];

/** Which side of a match. The engine reasons about sides; ids belong to the caller. */
export const Side = {
  HOME: 'HOME',
  AWAY: 'AWAY',
} as const;
export type Side = (typeof Side)[keyof typeof Side];

/**
 * Which part of a bracket a round belongs to.
 *
 * `MAIN` is the elimination tree that produces the champion. `THIRD_PLACE` is the
 * optional extra fixture, kept separate so that main-tree invariants (exactly one
 * terminal slot) stay simple to state and to verify.
 */
export const BracketSection = {
  MAIN: 'MAIN',
  THIRD_PLACE: 'THIRD_PLACE',
} as const;
export type BracketSection = (typeof BracketSection)[keyof typeof BracketSection];
