import { z } from 'zod';
import { entityIdSchema, isoDateTimeSchema, nonEmptyTextSchema, revisionSchema } from '../common/primitives.js';
import { matchDurationMinutesSchema } from './tournament.js';

/**
 * Scheduling settings, sessions, court unavailability, schedule locks and schedule
 * runs (Phase S2). Admin-only: nothing here is served by the public API, and a schedule
 * run never appears in a public match or schedule listing.
 *
 * Every mutation accepts an optional `expectedScheduleRevision`: when given, the request
 * is refused with `STALE_REVISION` unless the tournament's scheduling inputs are still at
 * that revision.
 */

/** Minutes, inclusive bounds shared with the database checks. */
export const restMinutesSchema = z.number().int().min(0).max(600);
export const bufferMinutesSchema = z.number().int().min(0).max(600);

const scheduleRevisionGuard = { expectedScheduleRevision: revisionSchema.optional() };

function startsBeforeEnds(body: { startsAt?: string | undefined; endsAt?: string | undefined }): boolean {
  return body.startsAt === undefined || body.endsAt === undefined || Date.parse(body.endsAt) > Date.parse(body.startsAt);
}
const WINDOW_ORDER = { message: 'Waktu selesai harus setelah waktu mulai', path: ['endsAt'] };

// ---------------------------------------------------------------------------
// Resources
// ---------------------------------------------------------------------------

export const tournamentSessionSchema = z.object({
  id: entityIdSchema,
  tournamentId: entityIdSchema,
  label: z.string(),
  startsAt: isoDateTimeSchema,
  endsAt: isoDateTimeSchema,
});
export type TournamentSession = z.infer<typeof tournamentSessionSchema>;

/** A fixture booked into a closure or outside every session: reported, never moved. */
export const scheduleConflictBookingSchema = z.object({
  matchId: entityIdSchema,
  matchNumber: z.number().int(),
  categoryCode: z.string(),
  courtId: entityIdSchema.nullable(),
  scheduledAt: isoDateTimeSchema,
  plannedEndAt: isoDateTimeSchema,
});
export type ScheduleConflictBooking = z.infer<typeof scheduleConflictBookingSchema>;

export const courtUnavailabilitySchema = z.object({
  id: entityIdSchema,
  tournamentId: entityIdSchema,
  courtId: entityIdSchema,
  startsAt: isoDateTimeSchema,
  endsAt: isoDateTimeSchema,
  reason: z.string(),
  createdBy: entityIdSchema.nullable(),
  createdAt: isoDateTimeSchema,
  /** Open bookings on this court that overlap this time. */
  conflicts: z.array(scheduleConflictBookingSchema),
});
export type CourtUnavailability = z.infer<typeof courtUnavailabilitySchema>;

export const categoryScheduleDurationSchema = z.object({
  categoryId: entityIdSchema,
  code: z.string(),
  /** The category's own estimate, or null to use the tournament's. */
  matchDurationMinutes: matchDurationMinutesSchema.nullable(),
  /** What a booking in this category uses: its own estimate, else the tournament's. */
  effectiveMatchDurationMinutes: matchDurationMinutesSchema,
});

/** `GET /admin/tournaments/:id/scheduling` */
export const schedulingSettingsSchema = z.object({
  tournamentId: entityIdSchema,
  scheduleRevision: revisionSchema,
  matchDurationMinutes: matchDurationMinutesSchema,
  minRestMinutes: restMinutesSchema,
  bufferMinutes: bufferMinutesSchema,
  categories: z.array(categoryScheduleDurationSchema),
  /** Empty means bookings may be made at any time (no session constraint). */
  sessions: z.array(tournamentSessionSchema),
  courtUnavailability: z.array(courtUnavailabilitySchema),
  /** Open bookings outside every session (only when sessions exist). */
  bookingsOutsideSessions: z.array(scheduleConflictBookingSchema),
});
export type SchedulingSettings = z.infer<typeof schedulingSettingsSchema>;

export const scheduleRunStatusSchema = z.enum(['DRAFT', 'APPLIED', 'DISCARDED']);
export type ScheduleRunStatus = z.infer<typeof scheduleRunStatusSchema>;

export const scheduleRunAssignmentSchema = z.object({
  matchId: entityIdSchema,
  courtId: entityIdSchema.nullable(),
  scheduledAt: isoDateTimeSchema.nullable(),
  plannedDurationMinutes: z.number().int().min(1).nullable(),
  locked: z.boolean(),
});
export type ScheduleRunAssignment = z.infer<typeof scheduleRunAssignmentSchema>;

export const scheduleRunSummarySchema = z.object({
  id: entityIdSchema,
  tournamentId: entityIdSchema,
  status: scheduleRunStatusSchema,
  solver: z.string(),
  seed: z.number().int().nullable(),
  parameters: z.record(z.string(), z.unknown()),
  inputHash: z.string(),
  baseScheduleRevision: revisionSchema,
  metrics: z.record(z.string(), z.unknown()),
  violations: z.array(z.unknown()),
  createdBy: entityIdSchema.nullable(),
  createdAt: isoDateTimeSchema,
  appliedAt: isoDateTimeSchema.nullable(),
  appliedBy: entityIdSchema.nullable(),
  discardedAt: isoDateTimeSchema.nullable(),
  /** False once the tournament's scheduling inputs have moved past `baseScheduleRevision`. */
  current: z.boolean(),
});
export type ScheduleRunSummary = z.infer<typeof scheduleRunSummarySchema>;

/** `GET /admin/schedule-runs/:id` */
export const scheduleRunSchema = scheduleRunSummarySchema.extend({
  assignments: z.array(scheduleRunAssignmentSchema),
});
export type ScheduleRun = z.infer<typeof scheduleRunSchema>;

/** `POST|DELETE /admin/matches/:id/schedule-lock` */
export const scheduleLockSchema = z.object({
  matchId: entityIdSchema,
  scheduleLockedAt: isoDateTimeSchema.nullable(),
  scheduleLockedBy: entityIdSchema.nullable(),
  scheduleRevision: revisionSchema,
});
export type ScheduleLock = z.infer<typeof scheduleLockSchema>;

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

/** `PATCH /admin/tournaments/:id/scheduling` */
export const updateSchedulingSettingsRequestSchema = z
  .object({
    minRestMinutes: restMinutesSchema.optional(),
    bufferMinutes: bufferMinutesSchema.optional(),
    ...scheduleRevisionGuard,
  })
  .refine((body) => body.minRestMinutes !== undefined || body.bufferMinutes !== undefined, { message: 'Isi minimal satu data' });
export type UpdateSchedulingSettingsRequest = z.infer<typeof updateSchedulingSettingsRequestSchema>;

/** `POST /admin/tournaments/:id/sessions` */
export const createTournamentSessionRequestSchema = z
  .object({
    label: nonEmptyTextSchema.max(100),
    startsAt: isoDateTimeSchema,
    endsAt: isoDateTimeSchema,
    ...scheduleRevisionGuard,
  })
  .refine(startsBeforeEnds, WINDOW_ORDER);
export type CreateTournamentSessionRequest = z.infer<typeof createTournamentSessionRequestSchema>;

/** `PATCH /admin/sessions/:id` */
export const updateTournamentSessionRequestSchema = z
  .object({
    label: nonEmptyTextSchema.max(100).optional(),
    startsAt: isoDateTimeSchema.optional(),
    endsAt: isoDateTimeSchema.optional(),
    ...scheduleRevisionGuard,
  })
  .refine((body) => body.label !== undefined || body.startsAt !== undefined || body.endsAt !== undefined, { message: 'Isi minimal satu data' })
  .refine(startsBeforeEnds, WINDOW_ORDER);
export type UpdateTournamentSessionRequest = z.infer<typeof updateTournamentSessionRequestSchema>;

/** `POST /admin/courts/:id/unavailability` */
export const createCourtUnavailabilityRequestSchema = z
  .object({
    startsAt: isoDateTimeSchema,
    endsAt: isoDateTimeSchema,
    reason: nonEmptyTextSchema.max(200),
    ...scheduleRevisionGuard,
  })
  .refine(startsBeforeEnds, WINDOW_ORDER);
export type CreateCourtUnavailabilityRequest = z.infer<typeof createCourtUnavailabilityRequestSchema>;

/** Body of the remaining scheduling mutations (deletes, lock, unlock); may be omitted. */
export const scheduleRevisionGuardSchema = z.preprocess((body) => body ?? {}, z.object(scheduleRevisionGuard));
export type ScheduleRevisionGuard = z.infer<typeof scheduleRevisionGuardSchema>;

// ---------------------------------------------------------------------------
// Generating a draft run (Phase S3)
// ---------------------------------------------------------------------------

const weightSchema = z.number().min(0).max(1000);

/**
 * `POST /admin/tournaments/:id/schedule-runs` — plans a DRAFT run with the scheduling
 * solver. Nothing public changes; the run is stored for review (applying it is Phase S4).
 * Every field is optional: by default every category and every live court is planned,
 * from now until the end of the last session, with seed 1.
 */
export const generateScheduleRunRequestSchema = z
  .object({
    /** Unsigned 32-bit; the same seed and inputs reproduce the same plan. */
    seed: z.number().int().min(0).max(4_294_967_295).optional(),
    /** New placements start at or after this; default: now. */
    startAt: isoDateTimeSchema.optional(),
    /** New placements end by this; default: the end of the last session (required without sessions). */
    endAt: isoDateTimeSchema.optional(),
    categoryIds: z.array(entityIdSchema).min(1).max(100).optional(),
    courtIds: z.array(entityIdSchema).min(1).max(100).optional(),
    /** Keep every existing booking and only place unbooked fixtures. Default false. */
    keepExistingBookings: z.boolean().optional(),
    /** AVOID (default): also keep possible knockout winners apart where possible. */
    provisionalParticipants: z.enum(['AVOID', 'IGNORE']).optional(),
    /** Start times are multiples of this many minutes. Default 5. */
    granularityMinutes: z.number().int().min(1).max(60).optional(),
    /**
     * Local-search iterations; 0 keeps the greedy plan. Default 1500, at most 3000: the solver
     * runs on the request thread, so the cap bounds how long one request can block it.
     */
    maxIterations: z.number().int().min(0).max(3000).optional(),
    weights: z
      .object({
        makespan: weightSchema.optional(),
        resourceIdle: weightSchema.optional(),
        participantWait: weightSchema.optional(),
        utilizationImbalance: weightSchema.optional(),
        lateness: weightSchema.optional(),
        changedAssignments: weightSchema.optional(),
      })
      .strict()
      .optional(),
    ...scheduleRevisionGuard,
  })
  .refine((body) => body.startAt === undefined || body.endAt === undefined || Date.parse(body.endAt) > Date.parse(body.startAt), { message: 'Batas akhir harus setelah waktu mulai', path: ['endAt'] });
export type GenerateScheduleRunRequest = z.infer<typeof generateScheduleRunRequestSchema>;

export const unscheduledReasonCertaintySchema = z.enum(['PROVEN', 'HEURISTIC']);

/** One fixture a generated run could not place, with the solver's reasons (Indonesian text). */
export const scheduleRunUnscheduledSchema = z.object({
  matchId: entityIdSchema,
  matchNumber: z.number().int().nullable(),
  categoryCode: z.string().nullable(),
  reasons: z.array(
    z.object({
      code: z.string(),
      /** PROVEN: no schedule of these inputs can place it. HEURISTIC: blocked in the plan found. */
      certainty: unscheduledReasonCertaintySchema,
      message: z.string(),
      courtIds: z.array(entityIdSchema).optional(),
      playerIds: z.array(entityIdSchema).optional(),
      matchIds: z.array(entityIdSchema).optional(),
    }),
  ),
});
export type ScheduleRunUnscheduled = z.infer<typeof scheduleRunUnscheduledSchema>;

const qualityMetricsSchema = z.object({
  placeableItems: z.number().int(),
  placedItems: z.number().int(),
  unscheduledItems: z.number().int(),
  fixedItems: z.number().int(),
  lastEnd: isoDateTimeSchema.nullable(),
  makespanMinutes: z.number(),
  resourceIdleMinutes: z.number(),
  participantWaitMinutes: z.number(),
  utilizationImbalanceMinutes: z.number(),
  latenessMinutes: z.number(),
  changedAssignments: z.number().int(),
  softCost: z.number(),
});

/** The `metrics` document of a solver-generated run (a run's `solver` starts with `greedy-local-search@`). */
export const generatedScheduleRunMetricsSchema = z.object({
  status: z.enum(['COMPLETE', 'PARTIAL']),
  valid: z.boolean(),
  optimality: z.literal('NOT_PROVEN'),
  inputFingerprint: z.string(),
  participantCoverage: z.enum(['COMPLETE', 'PARTIAL']),
  quality: z.object({
    greedy: qualityMetricsSchema,
    final: qualityMetricsSchema,
    softCostImprovement: z.number(),
    placedImprovement: z.number().int(),
  }),
  capacity: z.object({ demandMinutes: z.number(), supplyMinutes: z.number(), insufficient: z.boolean() }),
  statistics: z.record(z.string(), z.unknown()),
  unscheduled: z.array(scheduleRunUnscheduledSchema),
});
export type GeneratedScheduleRunMetrics = z.infer<typeof generatedScheduleRunMetricsSchema>;

/** One entry of a generated run's `violations`: validator findings, advisories and existing conflicts. */
export const scheduleRunFindingSchema = z.object({
  /** ERROR: breaks a rule (never expected in a generated run); WARNING: an advisory; BASELINE: already in the live schedule. */
  severity: z.enum(['ERROR', 'WARNING', 'BASELINE']),
  code: z.string(),
  message: z.string(),
  matchIds: z.array(entityIdSchema),
  courtId: entityIdSchema.optional(),
  playerIds: z.array(entityIdSchema).optional(),
});
export type ScheduleRunFinding = z.infer<typeof scheduleRunFindingSchema>;

// ---------------------------------------------------------------------------
// Reviewing, validating, applying and discarding a run (Phase S4)
// ---------------------------------------------------------------------------

/** How a fixture fares if the run is applied, compared with the live schedule. */
export const scheduleRunFixtureClassificationSchema = z.enum([
  /** No booking today; the run gives it one. */
  'NEWLY_SCHEDULED',
  /** Booked today; the run moves it (court, time or duration). */
  'RESCHEDULED',
  /** The run keeps today's booking exactly. */
  'UNCHANGED',
  /** Locked or in progress: kept exactly as it stands. */
  'PRESERVED_LOCKED',
  /** The run could not place it. */
  'UNSCHEDULED',
  /** The run's proposal for it no longer fits the live schedule (or the fixture changed). */
  'CONFLICTED',
]);
export type ScheduleRunFixtureClassification = z.infer<typeof scheduleRunFixtureClassificationSchema>;

export const scheduleRunBookingSchema = z.object({
  courtId: entityIdSchema.nullable(),
  scheduledAt: isoDateTimeSchema.nullable(),
  plannedDurationMinutes: z.number().int().min(1).nullable(),
});
export type ScheduleRunBooking = z.infer<typeof scheduleRunBookingSchema>;

export const scheduleRunFixtureComparisonSchema = z.object({
  matchId: entityIdSchema,
  matchNumber: z.number().int().nullable(),
  categoryCode: z.string().nullable(),
  roundLabel: z.string().nullable(),
  /** The fixture's live status, or null if it no longer exists. */
  status: z.string().nullable(),
  classification: scheduleRunFixtureClassificationSchema,
  /** Today's booking (null: none, or the fixture is no longer open). */
  current: scheduleRunBookingSchema.nullable(),
  /** The run's proposal (null: the run could not place it). */
  proposed: scheduleRunBookingSchema.nullable(),
  locked: z.boolean(),
  /** Indonesian explanation for the organiser. */
  explanation: z.string(),
  /** Codes of the live findings that involve this fixture. */
  findingCodes: z.array(z.string()),
});
export type ScheduleRunFixtureComparison = z.infer<typeof scheduleRunFixtureComparisonSchema>;

/** Why a run cannot be applied now; `code` is the API error an apply would answer with. */
export const scheduleRunBlockerSchema = z.object({
  code: z.string(),
  reason: z.enum([
    'RUN_APPLIED',
    'RUN_DISCARDED',
    'PARTIAL',
    'REVISION_MOVED',
    'INPUT_CHANGED',
    'FIXTURE_CLOSED',
    'FIXTURE_STARTED',
    'MISSING_ASSIGNMENT',
    'LOCK_CONFLICT',
    'DURATION_CHANGED',
    /** A live replan's new time has already passed (Phase S6). */
    'PAST_START',
    'HARD_CONFLICT',
  ]),
  message: z.string(),
  matchIds: z.array(entityIdSchema),
});
export type ScheduleRunBlocker = z.infer<typeof scheduleRunBlockerSchema>;

/**
 * `POST /admin/schedule-runs/:id/validate` — the run checked against the live schedule now.
 * Advisory only: applying re-checks everything under the schedule lock, so a valid answer
 * here never guarantees that a later apply succeeds.
 */
export const scheduleRunValidationSchema = z.object({
  runId: entityIdSchema,
  runStatus: scheduleRunStatusSchema,
  /** True when nothing blocks applying it right now. */
  eligible: z.boolean(),
  /** The scheduling inputs moved since the run was planned. */
  stale: z.boolean(),
  baseScheduleRevision: revisionSchema,
  currentScheduleRevision: revisionSchema,
  blockers: z.array(scheduleRunBlockerSchema),
  /** Hard-constraint findings of the proposal against the live schedule. */
  conflicts: z.array(scheduleRunFindingSchema),
  /** Advisories (possible knockout-winner clashes); applying needs `acknowledgeWarnings`. */
  warnings: z.array(scheduleRunFindingSchema),
  needsConfirmation: z.boolean(),
  participantCoverage: z.enum(['COMPLETE', 'PARTIAL']),
  /** Fixtures whose participants are not all known yet: never guaranteed clash-free. */
  unresolvedMatchIds: z.array(entityIdSchema),
  lockedConflictMatchIds: z.array(entityIdSchema),
  missingMatchIds: z.array(entityIdSchema),
  checkedAt: isoDateTimeSchema,
  /** Indonesian one-line verdict. */
  summary: z.string(),
});
export type ScheduleRunValidation = z.infer<typeof scheduleRunValidationSchema>;

/** `GET /admin/schedule-runs/:id/preview` */
export const scheduleRunPreviewSchema = scheduleRunSummarySchema.extend({
  fixtures: z.array(scheduleRunFixtureComparisonSchema),
  counts: z.record(scheduleRunFixtureClassificationSchema, z.number().int()),
  validation: scheduleRunValidationSchema,
});
export type ScheduleRunPreview = z.infer<typeof scheduleRunPreviewSchema>;

/** `POST /admin/schedule-runs/:id/apply` */
export const applyScheduleRunRequestSchema = z
  .object({
    /** Required: the schedule revision the organiser reviewed. */
    expectedScheduleRevision: revisionSchema,
    /** Required to be true when the run has advisories (possible knockout-winner clashes). */
    acknowledgeWarnings: z.boolean().optional(),
  })
  .strict();
export type ApplyScheduleRunRequest = z.infer<typeof applyScheduleRunRequestSchema>;

/** `POST /admin/schedule-runs/:id/discard` — the body may be omitted. */
export const discardScheduleRunRequestSchema = z.preprocess((body) => body ?? {}, z.object({}).strict());
export type DiscardScheduleRunRequest = z.infer<typeof discardScheduleRunRequestSchema>;

/** The answer to a successful apply. */
export const scheduleRunApplyResultSchema = z.object({
  run: scheduleRunSummarySchema,
  previousScheduleRevision: revisionSchema,
  /** Equal to the previous revision when the run changed no booking. */
  scheduleRevision: revisionSchema,
  changedMatchIds: z.array(entityIdSchema),
  warnings: z.array(scheduleRunFindingSchema),
  participantCoverage: z.enum(['COMPLETE', 'PARTIAL']),
});
export type ScheduleRunApplyResult = z.infer<typeof scheduleRunApplyResultSchema>;

// ---------------------------------------------------------------------------
// The planner's board (Phase S5): one read-only view of the live schedule
// ---------------------------------------------------------------------------

/** One non-rubber fixture as the planner draws it. */
export const scheduleBoardFixtureSchema = z.object({
  matchId: entityIdSchema,
  matchNumber: z.number().int(),
  categoryId: entityIdSchema,
  categoryCode: z.string(),
  roundNumber: z.number().int(),
  roundLabel: z.string(),
  kind: z.enum(['SINGLE', 'TIE']),
  status: z.enum(['SCHEDULED', 'READY', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']),
  /** Team names; null while a knockout side is still to be decided. */
  homeLabel: z.string().nullable(),
  awayLabel: z.string().nullable(),
  courtId: entityIdSchema.nullable(),
  scheduledAt: isoDateTimeSchema.nullable(),
  /** The booking's length: its captured duration, else today's estimate. */
  durationMinutes: z.number().int().min(1),
  /** True when the length was captured with the booking (Phase S2), false for an estimate. */
  durationCaptured: z.boolean(),
  /** Rubbers played in turn inside a TEAM tie (1 otherwise). */
  rubbers: z.number().int().min(1),
  scheduleLockedAt: isoDateTimeSchema.nullable(),
  /** Can be moved by a scheduling write (SCHEDULED/READY and not locked). */
  movable: z.boolean(),
  /** Can be locked now (SCHEDULED/READY, booked, not locked). */
  lockable: z.boolean(),
});
export type ScheduleBoardFixture = z.infer<typeof scheduleBoardFixtureSchema>;

export const scheduleBoardCourtSchema = z.object({
  id: entityIdSchema,
  name: z.string(),
  displayOrder: z.number().int(),
  status: z.enum(['AVAILABLE', 'IN_USE', 'UNAVAILABLE']),
});

/** `GET /admin/tournaments/:id/schedule-board` */
export const scheduleBoardSchema = z.object({
  tournamentId: entityIdSchema,
  tournamentName: z.string(),
  /** IANA zone every time on the board is shown in. */
  timezone: z.string(),
  scheduleRevision: revisionSchema,
  courts: z.array(scheduleBoardCourtSchema),
  fixtures: z.array(scheduleBoardFixtureSchema),
  /** The newest run, if any. */
  latestRun: scheduleRunSummarySchema.nullable(),
});
export type ScheduleBoard = z.infer<typeof scheduleBoardSchema>;

// ---------------------------------------------------------------------------
// Live operations (Phase S6)
// ---------------------------------------------------------------------------

/** Lifecycle from the match's own status: never a second source of truth. */
export const liveLifecycleSchema = z.enum(['SCHEDULED_NOT_STARTED', 'RUNNING', 'COMPLETED', 'CANCELLED']);
/** Derived, never stored: DELAYED is already late, AT_RISK is projected to be. */
export const liveOperationalSchema = z.enum(['ON_TIME', 'DELAYED', 'AT_RISK', 'DONE', 'UNSCHEDULED']);

export const liveFixtureSchema = z.object({
  matchId: entityIdSchema,
  matchNumber: z.number().int(),
  categoryCode: z.string(),
  roundLabel: z.string(),
  kind: z.enum(['SINGLE', 'TIE']),
  homeLabel: z.string().nullable(),
  awayLabel: z.string().nullable(),
  lifecycle: liveLifecycleSchema,
  operational: liveOperationalSchema,
  courtId: entityIdSchema.nullable(),
  scheduleLocked: z.boolean(),
  plannedStart: isoDateTimeSchema.nullable(),
  plannedEnd: isoDateTimeSchema.nullable(),
  /** Facts, from the server's own start and finish times. */
  actualStart: isoDateTimeSchema.nullable(),
  actualEnd: isoDateTimeSchema.nullable(),
  /** If nothing is moved. An estimate whenever `estimated` is true. */
  projectedStart: isoDateTimeSchema.nullable(),
  projectedEnd: isoDateTimeSchema.nullable(),
  estimated: z.boolean(),
  plannedDurationMinutes: z.number().int(),
  elapsedMinutes: z.number().nullable(),
  remainingMinutes: z.number().nullable(),
  startDelayMinutes: z.number().nullable(),
});
export type LiveFixture = z.infer<typeof liveFixtureSchema>;

/** CONFIRMED: already true. PROJECTED: will happen if nothing moves. INFO: context. */
export const liveFindingSeveritySchema = z.enum(['CONFIRMED', 'PROJECTED', 'INFO']);
export const liveFindingSchema = z.object({
  code: z.string(),
  severity: liveFindingSeveritySchema,
  /** Indonesian, for the organiser. */
  message: z.string(),
  /** The fixture affected first, then the one(s) causing it. */
  matchIds: z.array(entityIdSchema),
  courtId: entityIdSchema.optional(),
  playerIds: z.array(entityIdSchema).optional(),
  minutes: z.number().optional(),
});
export type LiveFinding = z.infer<typeof liveFindingSchema>;

export const courtOccupancySchema = z.object({
  courtId: entityIdSchema,
  courtName: z.string(),
  status: z.enum(['AVAILABLE', 'IN_USE', 'UNAVAILABLE']),
  runningMatchId: entityIdSchema.nullable(),
  /** End of the running match plus changeover: an estimate. */
  projectedReleaseAt: isoDateTimeSchema.nullable(),
  estimated: z.boolean(),
  nextMatchId: entityIdSchema.nullable(),
});

export const replanStrategySchema = z.enum(['MINIMAL_DISRUPTION', 'OPTIMIZE_REMAINING']);
export type ReplanStrategy = z.infer<typeof replanStrategySchema>;

/** `GET /admin/tournaments/:id/live` — live state and impact, computed now on the server. */
export const liveStatusSchema = z.object({
  tournamentId: entityIdSchema,
  timezone: z.string(),
  /** The server time everything was computed at (the only clock used). */
  asOf: isoDateTimeSchema,
  scheduleRevision: revisionSchema,
  policy: z.object({ delayGraceMinutes: z.number().int(), runningTailMinutes: z.number().int() }),
  summary: z.object({
    running: z.number().int(),
    notStarted: z.number().int(),
    delayed: z.number().int(),
    atRisk: z.number().int(),
    completed: z.number().int(),
    plannedLastEnd: isoDateTimeSchema.nullable(),
    projectedLastEnd: isoDateTimeSchema.nullable(),
    totalProjectedDelayMinutes: z.number(),
  }),
  fixtures: z.array(liveFixtureSchema),
  findings: z.array(liveFindingSchema),
  courts: z.array(courtOccupancySchema),
  /** Knockout fixtures whose players are not all known: never guaranteed clash-free. */
  unresolvedMatchIds: z.array(entityIdSchema),
  /** Bookings that cannot stand as published (what a minimal replan would move). */
  affectedMatchIds: z.array(entityIdSchema),
  recommendation: z.object({
    action: z.enum(['NONE', 'MONITOR', 'REPLAN']),
    strategy: replanStrategySchema.nullable(),
    message: z.string(),
  }),
});
export type LiveStatus = z.infer<typeof liveStatusSchema>;

/** `POST /admin/tournaments/:id/live-replans` — plans a DRAFT from the live state; never applies it. */
export const generateLiveReplanRequestSchema = z
  .object({
    strategy: replanStrategySchema,
    /** Why (kept with the run), e.g. "Pertandingan #4 molor". */
    reason: z.string().trim().max(200).optional(),
    seed: z.number().int().min(0).max(4_294_967_295).optional(),
    maxIterations: z.number().int().min(0).max(3000).optional(),
    expectedScheduleRevision: revisionSchema.optional(),
  })
  .strict();
export type GenerateLiveReplanRequest = z.infer<typeof generateLiveReplanRequestSchema>;

/** `metrics.live` of a live replan run: the disruption it causes and the delay it removes. */
export const liveReplanMetricsSchema = z.object({
  strategy: replanStrategySchema,
  /** AFFECTED_ONLY: only bookings that could not stand moved. ALL_FUTURE: every future booking could. */
  stage: z.enum(['AFFECTED_ONLY', 'ALL_FUTURE']),
  asOf: isoDateTimeSchema,
  reason: z.string().nullable(),
  affectedMatchIds: z.array(entityIdSchema),
  preservedMatchIds: z.array(entityIdSchema),
  changedMatchIds: z.array(entityIdSchema),
  changedCount: z.number().int(),
  /** Σ |new start − published start| over moved bookings, minutes. */
  totalShiftMinutes: z.number(),
  courtChanges: z.number().int(),
  doNothing: z.object({ projectedLastEnd: isoDateTimeSchema.nullable(), totalDelayMinutes: z.number() }),
  plan: z.object({ lastEnd: isoDateTimeSchema.nullable(), totalDelayMinutes: z.number() }),
  /** doNothing − plan total delay; positive is better. Delays are against published starts. */
  delayReductionMinutes: z.number(),
});
export type LiveReplanMetrics = z.infer<typeof liveReplanMetricsSchema>;
