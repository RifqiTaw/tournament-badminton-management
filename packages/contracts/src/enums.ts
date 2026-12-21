import { z } from 'zod';
import type {
  AssignmentMethod as DomainAssignmentMethod,
  BracketSection as DomainBracketSection,
  CategoryStatus as DomainCategoryStatus,
  CompetitionMode as DomainCompetitionMode,
  MatchKind as DomainMatchKind,
  TeamMatchFormat as DomainTeamMatchFormat,
  Discipline as DomainDiscipline,
  RubberGender as DomainRubberGender,
  GroupStatus as DomainGroupStatus,
  MatchResultType as DomainMatchResultType,
  MatchStatus as DomainMatchStatus,
  QualificationStatus as DomainQualificationStatus,
  SetStatus as DomainSetStatus,
  Side as DomainSide,
  SlotSourceType as DomainSlotSourceType,
  StageStatus as DomainStageStatus,
  StageType as DomainStageType,
  TeamStatus as DomainTeamStatus,
  TournamentFormat as DomainTournamentFormat,
  TournamentStatus as DomainTournamentStatus,
} from '@tournament/domain';
import type { Equals, Expect } from './common/type-assert.js';

/**
 * Zod mirrors of the domain enumerations (domain-model.md §3).
 *
 * The values are written out rather than imported at runtime, so this package keeps
 * no runtime dependency on the engine. The `_Assert` lines below make that safe: each
 * one fails to compile if a contract enum and its domain counterpart ever diverge, so
 * a value added to the engine cannot silently go missing from the wire contract.
 */

export const tournamentStatusSchema = z.enum([
  'DRAFT',
  'REGISTRATION_OPEN',
  'REGISTRATION_CLOSED',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
]);
export type TournamentStatus = z.infer<typeof tournamentStatusSchema>;

export const categoryStatusSchema = z.enum([
  'DRAFT',
  'REGISTRATION',
  'DRAW_COMPLETE',
  'GROUP_STAGE',
  'KNOCKOUT_STAGE',
  'COMPLETED',
]);
export type CategoryStatus = z.infer<typeof categoryStatusSchema>;

export const disciplineSchema = z.enum(['SINGLES', 'DOUBLES', 'TRIPLES']);
export type Discipline = z.infer<typeof disciplineSchema>;
/** What a category, an import row or a tie rubber can be: three a side exists only as a relay segment. */
export const categoryDisciplineSchema = disciplineSchema.exclude(['TRIPLES']);
export type CategoryDiscipline = z.infer<typeof categoryDisciplineSchema>;

export const rubberGenderSchema = z.enum(['MALE', 'FEMALE', 'MIXED']);
export type RubberGender = z.infer<typeof rubberGenderSchema>;

export const competitionModeSchema = z.enum(['INDIVIDUAL', 'TEAM']);
export type CompetitionMode = z.infer<typeof competitionModeSchema>;

export const teamMatchFormatSchema = z.enum(['NORMAL', 'RELAY']);
export type TeamMatchFormat = z.infer<typeof teamMatchFormatSchema>;

export const matchKindSchema = z.enum(['SINGLE', 'TIE', 'RUBBER']);
export type MatchKind = z.infer<typeof matchKindSchema>;

export const tournamentFormatSchema = z.enum(['GROUP_KNOCKOUT', 'SINGLE_ELIMINATION']);
export type TournamentFormat = z.infer<typeof tournamentFormatSchema>;

export const stageTypeSchema = z.enum(['GROUP', 'KNOCKOUT']);
export type StageType = z.infer<typeof stageTypeSchema>;

export const stageStatusSchema = z.enum(['PENDING', 'ACTIVE', 'COMPLETED']);
export type StageStatus = z.infer<typeof stageStatusSchema>;

export const groupStatusSchema = z.enum(['PENDING', 'IN_PROGRESS', 'COMPLETED']);
export type GroupStatus = z.infer<typeof groupStatusSchema>;

export const teamStatusSchema = z.enum(['ACTIVE', 'WITHDRAWN', 'DISQUALIFIED']);
export type TeamStatus = z.infer<typeof teamStatusSchema>;

export const matchStatusSchema = z.enum([
  'SCHEDULED',
  'READY',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
]);
export type MatchStatus = z.infer<typeof matchStatusSchema>;

export const matchResultTypeSchema = z.enum([
  'NORMAL',
  'WALKOVER',
  'RETIREMENT',
  'DISQUALIFICATION',
  'NO_RESULT',
]);
export type MatchResultType = z.infer<typeof matchResultTypeSchema>;

export const setStatusSchema = z.enum(['IN_PROGRESS', 'COMPLETED']);
export type SetStatus = z.infer<typeof setStatusSchema>;

export const slotSourceTypeSchema = z.enum(['QUALIFIER', 'BYE', 'WINNER_OF', 'LOSER_OF']);
export type SlotSourceType = z.infer<typeof slotSourceTypeSchema>;

export const assignmentMethodSchema = z.enum(['RANDOM', 'SEEDED', 'MANUAL', 'REPLACEMENT']);
export type AssignmentMethod = z.infer<typeof assignmentMethodSchema>;

export const qualificationStatusSchema = z.enum([
  'QUALIFIED',
  'ELIMINATED',
  'UNDECIDED',
  'TIE_UNRESOLVED',
]);
export type QualificationStatus = z.infer<typeof qualificationStatusSchema>;

export const sideSchema = z.enum(['HOME', 'AWAY']);
export type Side = z.infer<typeof sideSchema>;

export const bracketSectionSchema = z.enum(['MAIN', 'THIRD_PLACE']);
export type BracketSection = z.infer<typeof bracketSectionSchema>;

/**
 * Registration status.
 *
 * Note: `Registration` is an API- and database-level entity (domain-model.md §3.5).
 * The engine has no registration type, so this enum has no domain counterpart to
 * assert against.
 */
export const registrationStatusSchema = z.enum([
  'PENDING',
  'CONFIRMED',
  'WAITLISTED',
  'REJECTED',
  'CANCELLED',
]);
export type RegistrationStatus = z.infer<typeof registrationStatusSchema>;

/** Payment status. Informational in V1, never a gate (domain-model.md §3.5). */
export const paymentStatusSchema = z.enum(['UNPAID', 'PAID', 'WAIVED']);
export type PaymentStatus = z.infer<typeof paymentStatusSchema>;

/** Court availability. Also API-level only. */
export const courtStatusSchema = z.enum(['AVAILABLE', 'IN_USE', 'UNAVAILABLE']);
export type CourtStatus = z.infer<typeof courtStatusSchema>;

/** How an admin resolved a tie the engine refused to break. */
export const tieBreakMethodSchema = z.enum([
  'DRAWN_LOT',
  'COMMITTEE_DECISION',
  'PLAYOFF_RESULT',
]);
export type TieBreakMethod = z.infer<typeof tieBreakMethodSchema>;

// ---------------------------------------------------------------------------
// Compile-time drift guards
//
// Each line below fails to compile if the contract enum and the domain enum stop
// being exactly equal. That is the whole point: the wire contract cannot silently
// fall behind the engine.
// ---------------------------------------------------------------------------

type _AssertTournamentStatus = Expect<Equals<TournamentStatus, DomainTournamentStatus>>;
type _AssertCategoryStatus = Expect<Equals<CategoryStatus, DomainCategoryStatus>>;
type _AssertDiscipline = Expect<Equals<Discipline, DomainDiscipline>>;
type _AssertRubberGender = Expect<Equals<RubberGender, DomainRubberGender>>;
type _AssertCompetitionMode = Expect<Equals<CompetitionMode, DomainCompetitionMode>>;
type _AssertTeamMatchFormat = Expect<Equals<TeamMatchFormat, DomainTeamMatchFormat>>;
type _AssertMatchKind = Expect<Equals<MatchKind, DomainMatchKind>>;
type _AssertTournamentFormat = Expect<Equals<TournamentFormat, DomainTournamentFormat>>;
type _AssertStageType = Expect<Equals<StageType, DomainStageType>>;
type _AssertStageStatus = Expect<Equals<StageStatus, DomainStageStatus>>;
type _AssertGroupStatus = Expect<Equals<GroupStatus, DomainGroupStatus>>;
type _AssertTeamStatus = Expect<Equals<TeamStatus, DomainTeamStatus>>;
type _AssertMatchStatus = Expect<Equals<MatchStatus, DomainMatchStatus>>;
type _AssertMatchResultType = Expect<Equals<MatchResultType, DomainMatchResultType>>;
type _AssertSetStatus = Expect<Equals<SetStatus, DomainSetStatus>>;
type _AssertSlotSourceType = Expect<Equals<SlotSourceType, DomainSlotSourceType>>;
type _AssertAssignmentMethod = Expect<Equals<AssignmentMethod, DomainAssignmentMethod>>;
type _AssertQualificationStatus = Expect<
  Equals<QualificationStatus, DomainQualificationStatus>
>;
type _AssertSide = Expect<Equals<Side, DomainSide>>;
type _AssertBracketSection = Expect<Equals<BracketSection, DomainBracketSection>>;

// `noUnusedLocals` would otherwise flag the assertions above; exporting them keeps
// them checked without weakening the compiler settings for real code.
export type ContractEnumAssertions = [
  _AssertTournamentStatus,
  _AssertCategoryStatus,
  _AssertDiscipline,
  _AssertRubberGender,
  _AssertCompetitionMode,
  _AssertTeamMatchFormat,
  _AssertMatchKind,
  _AssertTournamentFormat,
  _AssertStageType,
  _AssertStageStatus,
  _AssertGroupStatus,
  _AssertTeamStatus,
  _AssertMatchStatus,
  _AssertMatchResultType,
  _AssertSetStatus,
  _AssertSlotSourceType,
  _AssertAssignmentMethod,
  _AssertQualificationStatus,
  _AssertSide,
  _AssertBracketSection,
];
