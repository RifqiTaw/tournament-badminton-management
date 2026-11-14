/**
 * The generic scheduling model. Nothing here knows what is being scheduled: a court,
 * a field or a room is a `SchedulingResource`; a player is a participant id; a match,
 * a session or an exam is a `ScheduledItem`; "the final needs the semi-finals' winners"
 * is a `SchedulingDependency`. Applications map their own entities onto these shapes.
 */

/**
 * An unambiguous instant: ISO-8601 with an explicit `Z` or `±hh:mm` offset, e.g.
 * `2026-11-04T02:00:00.000Z`. A string without an offset is rejected rather than read
 * in the host machine's local timezone.
 */
export type Instant = string;

/** A half-open interval `[start, end)`: back-to-back intervals do not overlap. */
export interface TimeInterval {
  readonly start: Instant;
  readonly end: Instant;
}

export interface SchedulingResource {
  readonly id: string;
  /** `false` when the resource exists but may not take assignments. Default `true`. */
  readonly available?: boolean;
  /** `false` when any number of items may use it at once. Default `true`. */
  readonly exclusive?: boolean;
  /** Times the resource cannot be used (maintenance, a closure). No item may overlap one. */
  readonly unavailableIntervals?: readonly TimeInterval[];
}

export interface ScheduledItem {
  readonly id: string;
  /** The resource it is assigned to; `null`/absent while unassigned. */
  readonly resourceId?: string | null;
  /** Its planned interval; `null`/absent while it has no time. */
  readonly interval?: TimeInterval | null;
  /** The participants already known to take part. */
  readonly participantIds?: readonly string[];
  /**
   * `true` when some participants are not known yet — typically decided by the
   * outcome of a predecessor. Participant checks for such an item are incomplete.
   */
  readonly hasUnresolvedParticipants?: boolean;
  /** An immutable assignment: its resource and interval may not change. */
  readonly locked?: boolean;
}

/** `successor` may not start before `predecessor`'s planned end (plus any gap). */
export interface SchedulingDependency {
  readonly predecessorId: string;
  readonly successorId: string;
  /**
   * `true` when participants of the predecessor go on to take part in the successor
   * (a knockout winner). The minimum participant rest then also applies to the gap.
   */
  readonly carriesParticipants?: boolean;
  /** A minimum gap of its own, in minutes. Default 0. */
  readonly minimumGapMinutes?: number;
}

export interface SchedulingConstraints {
  /** Minimum rest between two items of the same participant, in minutes. Default 0. */
  readonly minimumRestMinutes?: number;
  /** Minimum gap between two items on one exclusive resource (changeover), in minutes. Default 0. */
  readonly resourceChangeoverMinutes?: number;
  /**
   * When given, every scheduled item must lie entirely inside one of these windows
   * (sessions; breaks are the gaps). Absent means no window constraint; an empty list
   * means nothing may be scheduled.
   */
  readonly planningWindows?: readonly TimeInterval[];
}

export interface ScheduleValidationInput {
  readonly items: readonly ScheduledItem[];
  readonly resources: readonly SchedulingResource[];
  readonly dependencies?: readonly SchedulingDependency[];
  readonly constraints?: SchedulingConstraints;
}

export interface ScheduleChangeValidationInput extends ScheduleValidationInput {
  /**
   * The schedule as it stands. `items` is the proposal; an item whose resource or
   * interval differs from its baseline entry (or that has none) is a change.
   */
  readonly baseline: readonly ScheduledItem[];
}

/**
 * Every violation code, in the order violations are reported. Input problems first,
 * then hard constraints, then advisories.
 */
export const SCHEDULE_VIOLATION_CODES = [
  'INVALID_IDENTIFIER',
  'DUPLICATE_ITEM_ID',
  'DUPLICATE_RESOURCE_ID',
  'INVALID_TIMESTAMP',
  'NON_POSITIVE_DURATION',
  'INVALID_CONSTRAINT',
  'UNKNOWN_DEPENDENCY_ITEM',
  'DEPENDENCY_CYCLE',
  'UNKNOWN_RESOURCE',
  'RESOURCE_UNAVAILABLE',
  'LOCKED_ITEM_CHANGED',
  'OUTSIDE_PLANNING_WINDOW',
  'RESOURCE_UNAVAILABLE_WINDOW',
  'RESOURCE_OVERLAP',
  'RESOURCE_CHANGEOVER',
  'PARTICIPANT_OVERLAP',
  'PARTICIPANT_REST',
  'DEPENDENCY_NOT_SCHEDULED',
  'DEPENDENCY_ORDER',
  'POTENTIAL_PARTICIPANT_CONFLICT',
] as const;

export type ScheduleViolationCode = (typeof SCHEDULE_VIOLATION_CODES)[number];

/** `ERROR` makes a schedule invalid; `WARNING` is an advisory that cannot be decided yet. */
export type ViolationSeverity = 'ERROR' | 'WARNING';

export interface ScheduleViolation {
  readonly code: ScheduleViolationCode;
  readonly severity: ViolationSeverity;
  /** A developer-facing English description. Applications render their own text from the fields. */
  readonly message: string;
  /** The items involved, sorted. For a dependency, `[predecessor, successor]` are both present. */
  readonly itemIds: readonly string[];
  readonly resourceId?: string;
  /** The participants involved, sorted. */
  readonly participantIds?: readonly string[];
  /** For a dependency violation: the predecessor and the successor. */
  readonly predecessorId?: string;
  readonly successorId?: string;
  /** For rest and dependency violations, in minutes. */
  readonly requiredGapMinutes?: number;
  readonly actualGapMinutes?: number;
  /** The offending raw value, for input problems. */
  readonly value?: string;
}

export interface ScheduleValidationResult {
  /** `true` when there are no `ERROR` violations. */
  readonly valid: boolean;
  /** `ERROR` violations, in a stable order independent of input order. */
  readonly violations: readonly ScheduleViolation[];
  /** `WARNING` advisories, in the same stable order. */
  readonly warnings: readonly ScheduleViolation[];
  /**
   * `PARTIAL` when some scheduled item has unresolved participants: participant
   * safety for those items is only as good as the advisories, never proven.
   */
  readonly participantCoverage: 'COMPLETE' | 'PARTIAL';
  /** Scheduled items whose participants are not all known yet, sorted. */
  readonly unresolvedItemIds: readonly string[];
}
