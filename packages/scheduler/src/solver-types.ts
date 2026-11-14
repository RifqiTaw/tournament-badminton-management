import type {
  Instant,
  ScheduleViolation,
  ScheduleViolationCode,
  SchedulingConstraints,
  SchedulingDependency,
  SchedulingResource,
  TimeInterval,
} from './types.js';

/**
 * The solver's public model (Phase S3). Like the validator it is generic: an item is
 * anything with a duration that needs one resource for a while, a participant is any
 * id that cannot be in two places at once, a dependency is "may not start before that
 * ends". Resources, dependencies and constraints are the validator's own types, so a
 * solver input is a validator input plus durations and placement rules.
 */

export const SOLVER_NAME = 'greedy-local-search';
export const SOLVER_VERSION = '1.1.0';

/** An item's existing booking. `end` defaults to `start` plus the item's duration. */
export interface SolverAssignmentInput {
  readonly resourceId: string;
  readonly start: Instant;
  readonly end?: Instant;
}

export interface SolverItem {
  readonly id: string;
  /** The estimated duration of a new placement, in minutes: finite and positive. */
  readonly durationMinutes: number;
  /** The participants already known to take part. */
  readonly participantIds?: readonly string[];
  /** `true` when some participants are decided later by predecessors (knockout winners). */
  readonly hasUnresolvedParticipants?: boolean;
  /** The resources it may use. Absent: any resource. Unknown or unavailable ids are ignored. */
  readonly eligibleResourceIds?: readonly string[];
  /** Its current booking, if any. */
  readonly assignment?: SolverAssignmentInput | null;
  /**
   * Immutable (in progress, or locked by a person). A locked item keeps its booking
   * exactly; a locked item without one stays unassigned. The solver never moves it.
   */
  readonly locked?: boolean;
  /** No placement may start before this instant (a release time). */
  readonly earliestStart?: Instant;
  /** Soft: finishing after this instant counts as lateness. */
  readonly dueAt?: Instant;
  /** Placed earlier in the construction order when higher. Default 0. */
  readonly priority?: number;
  /** Among equal priorities, placed earlier when lower (e.g. a round number). Default 0. */
  readonly sequence?: number;
}

export interface SolverInput {
  readonly items: readonly SolverItem[];
  readonly resources: readonly SchedulingResource[];
  readonly dependencies?: readonly SchedulingDependency[];
  /** Rest, changeover and planning windows — exactly as the validator reads them. */
  readonly constraints?: SchedulingConstraints;
  /**
   * Where new placements may go. Required when there are no planning windows; with
   * them, new placements must satisfy both. Existing bookings outside it are kept as
   * they are (fixed ones) and still constrain participants and resources.
   */
  readonly horizon?: TimeInterval;
}

/**
 * Soft-objective weights: cost per unit of each metric. Every metric is in minutes
 * (changed assignments: per item), so a weight reads as "one minute of this costs as
 * much as `w` minutes of a weight-1 metric". Unscheduled items are not weighted: they
 * are compared first, lexicographically, so no amount of soft quality can buy one.
 */
export interface ObjectiveWeights {
  readonly makespan: number;
  readonly resourceIdle: number;
  readonly participantWait: number;
  readonly utilizationImbalance: number;
  readonly lateness: number;
  readonly changedAssignments: number;
  /** Minutes each booking moves from its existing start, summed (Phase S6; default 0). */
  readonly displacement: number;
  /** Bookings that change resource (Phase S6; default 0). */
  readonly resourceChanges: number;
}

export const DEFAULT_OBJECTIVE_WEIGHTS: ObjectiveWeights = Object.freeze({
  makespan: 10,
  resourceIdle: 1,
  participantWait: 1,
  utilizationImbalance: 1,
  lateness: 5,
  changedAssignments: 0,
  displacement: 0,
  resourceChanges: 0,
});

export interface SolverBudget {
  /** Local-search iterations. 0 returns the greedy construction unchanged. */
  readonly maxIterations: number;
  /** Slot searches (one item on one resource) across construction and search. */
  readonly maxEvaluations: number;
}

export const DEFAULT_SOLVER_BUDGET: SolverBudget = Object.freeze({ maxIterations: 1500, maxEvaluations: 150_000 });

export interface SolverOptions {
  /** Unsigned 32-bit seed for the local search. Default 1. */
  readonly seed?: number;
  /** New placements start on multiples of this many minutes (epoch-aligned). Default 5. */
  readonly granularityMinutes?: number;
  /** Keep every existing booking as it is and only place unbooked items. Default `false`. */
  readonly keepExistingAssignments?: boolean;
  /**
   * `AVOID` (default): also keep possible future participants apart (knockout winners),
   * falling back to ignoring them only for an item that cannot be placed otherwise;
   * every remaining possibility is reported as a warning. `IGNORE`: plan only for the
   * participants already known.
   */
  readonly provisionalParticipants?: 'AVOID' | 'IGNORE';
  readonly weights?: Partial<ObjectiveWeights>;
  readonly budget?: Partial<SolverBudget>;
}

export interface ResolvedSolverOptions {
  readonly seed: number;
  readonly granularityMinutes: number;
  readonly keepExistingAssignments: boolean;
  readonly provisionalParticipants: 'AVOID' | 'IGNORE';
  readonly weights: ObjectiveWeights;
  readonly budget: SolverBudget;
}

export interface SolverAssignment {
  readonly itemId: string;
  readonly resourceId: string;
  readonly start: Instant;
  readonly end: Instant;
  readonly durationMinutes: number;
  /** `FIXED`: an existing booking the solver had to keep. `PLACED`: chosen by the solver. */
  readonly source: 'FIXED' | 'PLACED';
  /** `true` when it differs from the item's existing booking (or it had none). */
  readonly changed: boolean;
}

/**
 * Why an item is unscheduled. `PROVEN` reasons hold for every possible schedule of
 * the input (no search could place the item); `HEURISTIC` ones describe what blocks it
 * in the schedule found — a different arrangement of other items might make room.
 */
export const UNSCHEDULED_REASON_CODES = [
  'INVALID_DURATION',
  'LOCKED_UNASSIGNED',
  'DEPENDENCY_CYCLE',
  'NO_ELIGIBLE_RESOURCE',
  'NO_PLANNING_WINDOW',
  'DURATION_EXCEEDS_WINDOWS',
  'RESOURCE_UNAVAILABLE',
  'LOCKED_BOOKING_CONFLICT',
  'DEPENDENCY_UNSCHEDULED',
  'DEPENDENCY_WINDOW',
  'RESOURCE_CAPACITY',
  'PARTICIPANT_CONFLICT',
  'MINIMUM_REST_CONFLICT',
  'CHANGEOVER_CONFLICT',
  'SEARCH_EXHAUSTED',
  'VALIDATION_REJECTED',
] as const;

export type UnscheduledReasonCode = (typeof UNSCHEDULED_REASON_CODES)[number];

export interface UnscheduledReason {
  readonly code: UnscheduledReasonCode;
  readonly certainty: 'PROVEN' | 'HEURISTIC';
  /** A developer-facing English description; applications render their own text. */
  readonly message: string;
  readonly resourceIds?: readonly string[];
  readonly participantIds?: readonly string[];
  /** Other items involved: predecessors, or the bookings in the way. */
  readonly relatedItemIds?: readonly string[];
}

export interface UnscheduledItem {
  readonly itemId: string;
  readonly reasons: readonly UnscheduledReason[];
}

/** Every duration metric is in minutes. */
export interface QualityMetrics {
  /** Items the solver was free to place, and how many of them it placed. */
  readonly placeableItems: number;
  readonly placedItems: number;
  readonly unscheduledItems: number;
  readonly fixedItems: number;
  /** The latest end of any booking, or `null` when there is none. */
  readonly lastEnd: Instant | null;
  /** Planning-window minutes elapsed until the last booking ends (nights and breaks excluded). */
  readonly makespanMinutes: number;
  /** Idle time on resources between consecutive bookings in one window, beyond the changeover. */
  readonly resourceIdleMinutes: number;
  /** Participants' waiting between consecutive bookings in one window, beyond the minimum rest. */
  readonly participantWaitMinutes: number;
  /** Population standard deviation of booked minutes across available resources. */
  readonly utilizationImbalanceMinutes: number;
  /** Minutes finished after `dueAt`, summed. */
  readonly latenessMinutes: number;
  /** Items whose booking differs from their existing one (including removed bookings). */
  readonly changedAssignments: number;
  /** Σ |new start − existing start| over items that keep a booking, minutes. */
  readonly displacementMinutes: number;
  /** Items whose booking moves to another resource. */
  readonly resourceChanges: number;
  /** The weighted sum of the soft metrics above. Lower is better. */
  readonly softCost: number;
}

export interface SolverStatistics {
  /** Slot searches: one item against one resource. */
  readonly candidateEvaluations: number;
  readonly constructionEvaluations: number;
  readonly objectiveEvaluations: number;
  readonly iterations: number;
  readonly acceptedMoves: number;
  readonly improvingMoves: number;
  readonly movesTried: Readonly<Record<'RELOCATE' | 'SWAP' | 'CHAIN_SHIFT' | 'RUIN_RECREATE', number>>;
  /** Placements that had to ignore possible future participants (`AVOID` fallback). */
  readonly provisionalFallbacks: number;
  readonly validationRuns: number;
  /** Placements the final validation refused (a solver defect if ever non-zero). */
  readonly rejectedByValidation: number;
  /** Why the search stopped. */
  readonly stopReason: 'NO_MOVABLE_ITEMS' | 'ITERATION_BUDGET' | 'EVALUATION_BUDGET' | 'INVALID_INPUT';
}

export type SolverInputIssueCode = 'MISSING_HORIZON' | 'INVALID_OPTION' | 'INVALID_ITEM_TIME';

export interface SolverInputIssue {
  readonly code: ScheduleViolationCode | SolverInputIssueCode;
  readonly message: string;
  readonly itemIds: readonly string[];
  readonly value?: string;
}

export interface SolverResult {
  readonly solver: { readonly name: string; readonly version: string };
  readonly seed: number;
  readonly options: ResolvedSolverOptions;
  /** A hash of the normalised input: equal inputs (in any order) hash equally. */
  readonly inputFingerprint: string;
  /**
   * `COMPLETE`: every placeable item is placed. `PARTIAL`: some are not (see
   * `unscheduled`). `INVALID_INPUT`: nothing was planned (see `inputIssues`).
   */
  readonly status: 'COMPLETE' | 'PARTIAL' | 'INVALID_INPUT';
  /** Heuristic search never proves optimality; this is always `NOT_PROVEN`. */
  readonly optimality: 'NOT_PROVEN';
  /** The final validator verdict on the proposal (changes against the existing bookings). */
  readonly valid: boolean;
  readonly assignments: readonly SolverAssignment[];
  readonly unscheduled: readonly UnscheduledItem[];
  /** Validator errors involving a change. Empty for every result the solver produces. */
  readonly violations: readonly ScheduleViolation[];
  /** Validator advisories (possible conflicts of unknown future participants). */
  readonly warnings: readonly ScheduleViolation[];
  readonly participantCoverage: 'COMPLETE' | 'PARTIAL';
  readonly unresolvedItemIds: readonly string[];
  /** Conflicts already present among the existing bookings, for information. */
  readonly baselineViolations: readonly ScheduleViolation[];
  readonly inputIssues: readonly SolverInputIssue[];
  readonly quality: {
    readonly greedy: QualityMetrics;
    readonly final: QualityMetrics;
    /** `greedy.softCost - final.softCost` (never negative: the greedy result is kept if better). */
    readonly softCostImprovement: number;
    readonly placedImprovement: number;
  };
  readonly diagnostics: {
    /**
     * Minutes of work against minutes of resource time inside the planning windows
     * (closures removed). Demand above supply proves not everything can be placed.
     */
    readonly capacity: { readonly demandMinutes: number; readonly supplyMinutes: number; readonly insufficient: boolean };
  };
  readonly statistics: SolverStatistics;
}
