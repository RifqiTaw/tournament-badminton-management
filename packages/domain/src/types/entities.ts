import type { ScoringRules } from '../config/scoring-rules.js';
import type {
  AssignmentMethod,
  BracketSection,
  GroupStatus,
  MatchResultType,
  MatchStatus,
  SetStatus,
  SlotSourceType,
  StageStatus,
  StageType,
  TeamStatus,
} from './enums.js';

/**
 * Entity shapes as the engine sees them (domain-model.md §6).
 *
 * These are plain, readonly data — not classes, not ORM rows. The engine receives
 * them, computes, and returns new values. Persistence concerns (foreign keys,
 * timestamps the engine does not use, revision counters) are deliberately absent or
 * optional: the application layer owns those.
 *
 * Identifiers are opaque strings. The engine never generates one (ADR-020); when a
 * new entity must be identified, the caller supplies the id or the engine uses a
 * deterministic structural key.
 */

export type TeamId = string;
export type MatchId = string;
export type GroupId = string;
export type StageId = string;
export type SlotId = string;

/** A competitor. Singles and doubles are the same thing to the engine (ADR-014). */
export interface Team {
  readonly id: TeamId;
  readonly displayName: string;
  readonly status: TeamStatus;
  /** Optional protected seed used by the draw and by bracket placement. */
  readonly seed?: number;
  /** Used only by the best-effort club-separation draw constraint. */
  readonly clubName?: string;
}

/** The assignment of one team to one group, and how it got there. */
export interface GroupMembership {
  readonly groupId: GroupId;
  readonly teamId: TeamId;
  /** 1-based slot inside the group. Drives fixture generation, not team id. */
  readonly position: number;
  readonly assignmentMethod: AssignmentMethod;
}

export interface Group {
  readonly id: GroupId;
  readonly stageId: StageId;
  readonly name: string;
  readonly displayOrder: number;
  readonly status: GroupStatus;
}

/** One game within a match. The lowest-level fact in the system. */
export interface MatchSet {
  readonly setNumber: number;
  readonly homeScore: number;
  readonly awayScore: number;
  readonly status: SetStatus;
  /**
   * The winning side, or `null` for a set that was completed without being won —
   * which happens exactly once, on the interrupted set of a retirement.
   */
  readonly winner: 'HOME' | 'AWAY' | null;
}

/**
 * A single contest. The atomic unit of truth for results: standings and brackets are
 * both derived from these.
 */
export interface Match {
  readonly id: MatchId;
  readonly stageId: StageId;
  /** Set for group matches, absent for knockout matches. */
  readonly groupId?: GroupId;
  /** Set for knockout matches, absent for group matches. */
  readonly bracketSlotId?: SlotId;
  readonly roundNumber: number;
  readonly roundLabel: string;
  /** Null in a knockout fixture whose feeding matches have not resolved yet. */
  readonly homeTeamId: TeamId | null;
  readonly awayTeamId: TeamId | null;
  readonly status: MatchStatus;
  readonly resultType: MatchResultType | null;
  readonly winnerTeamId: TeamId | null;
  /** Who forfeited, for a walkover. */
  readonly walkoverAgainstTeamId?: TeamId | null;
  /** Who retired, for a retirement. */
  readonly retiredTeamId?: TeamId | null;
  readonly sets: readonly MatchSet[];
  /** Standings-only relay projection: cumulative points, never synthetic games. */
  readonly relayScore?: { readonly homeScore: number; readonly awayScore: number };
  /** Frozen at match creation and immutable thereafter (ADR-004). */
  readonly scoringRules: ScoringRules;
  readonly startedAt?: string | null;
  readonly completedAt?: string | null;
}

export interface Stage {
  readonly id: StageId;
  readonly sequence: number;
  readonly name: string;
  readonly type: StageType;
  readonly status: StageStatus;
  readonly activatedAt?: string | null;
  readonly completedAt?: string | null;
}

/** A position in the knockout tree, plus the wiring that says where its winner goes. */
export interface BracketSlot {
  readonly id: SlotId;
  readonly roundNumber: number;
  /** 1-based position within the round. */
  readonly slotIndex: number;
  readonly section: BracketSection;
  readonly teamId: TeamId | null;
  readonly sourceType: SlotSourceType;
  /** Where this slot's occupant came from: a group rank, or a feeding match. */
  readonly sourceRef?: Readonly<Record<string, unknown>>;
  /** The slot this slot's winner advances into. `null` only for the champion slot. */
  readonly feedsIntoSlotId: SlotId | null;
  readonly isBye: boolean;
  /** Seeding position used to place this slot. */
  readonly seedNumber: number | null;
}

export interface BracketRound {
  readonly roundNumber: number;
  readonly name: string;
  readonly section: BracketSection;
  /** Teams entering this round: `size / 2^(roundNumber - 1)`. */
  readonly slotCount: number;
  /** False for the terminal champion round, which holds a result rather than a fixture. */
  readonly hasMatches: boolean;
}

/**
 * The knockout tree: shape plus current occupancy.
 *
 * Occupancy is derived data (domain-model.md §3.14) — it is materialised here for
 * convenience but must always be reproducible by replaying terminal matches.
 */
export interface Bracket {
  readonly size: number;
  /** Number of playing rounds: `log2(size)`. The champion round is not counted. */
  readonly roundCount: number;
  readonly rounds: readonly BracketRound[];
  readonly slots: readonly BracketSlot[];
  readonly thirdPlaceMatch: boolean;
}

/** An admin's recorded manual resolution of a tie. An engine input, not an override. */
export interface TieBreakDecision {
  readonly tieGroupId: string;
  readonly orderedTeamIds: readonly TeamId[];
  readonly method: 'DRAWN_LOT' | 'COMMITTEE_DECISION' | 'PLAYOFF_RESULT';
  readonly reason: string;
}
