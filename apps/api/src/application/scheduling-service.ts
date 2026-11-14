import { performance } from 'node:perf_hooks';

import type {
  ApplyScheduleRunRequest,
  CreateCourtUnavailabilityRequest,
  CreateTournamentSessionRequest,
  GenerateLiveReplanRequest,
  GenerateScheduleRunRequest,
  ScheduleRevisionGuard,
  ScheduleRunStatus,
  UpdateSchedulingSettingsRequest,
  UpdateTournamentSessionRequest,
} from '@tournament/contracts';
import {
  courts,
  courtUnavailability,
  matches,
  scheduleRunAssignments,
  scheduleRuns,
  tournamentCategories,
  teams,
  tournamentSessions,
  tournaments,
  type Transaction,
} from '@tournament/database';
import { generateSchedule, SOLVER_NAME, SOLVER_VERSION, type ScheduledItem, type ScheduleViolation, type SolverResult } from '@tournament/scheduler';
import { and, asc, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';

import type { ApplicationContext, Principal } from './context.js';
import { toIsoString, toIsoStringOrNull } from './context.js';
import { ApplicationError, fail } from './errors.js';
import { writeAudit } from './persistence.js';
import { affectedFixtures, buildLiveReplanInput, describeLiveFinding, LIVE_POLICY, liveReservations, projectTournament, STRATEGY_WEIGHTS } from './live-schedule.js';
import { describeFinding, evaluateRun, withoutApiCode, type RunAssignmentRecord, type RunEvaluation, type RunRecord } from './schedule-run-review.js';
import { OPEN_MATCH_STATUSES } from './team-tie.js';
import {
  assertScheduleRevision,
  bookingsDuring,
  bookingsOutsideSessions,
  buildTournamentSolverInput,
  bumpScheduleRevision,
  describeUnscheduledReason,
  loadTournamentSchedule,
  lockTournamentSchedule,
  planningInputHash,
  type TournamentSchedule,
} from './tournament-schedule.js';

/**
 * Scheduling inputs and draft schedule runs (Phase S2).
 *
 * Every mutation follows the scheduling protocol: the tournament's schedule lock first,
 * then the optional `expectedScheduleRevision` check, the change, one schedule-revision
 * increment and an audit row, all in one transaction; realtime publishes after commit.
 * Mutations answer with the tournament's refreshed scheduling settings, so a client gets
 * the new revision and any bookings the change put in conflict in one round trip.
 *
 * Policies:
 * - Sessions are optional. Without any, bookings may be made at any time (Phase S1
 *   behaviour). With some, every new booking must fit inside one; no default hours are
 *   ever invented. Sessions of one tournament may touch but never overlap.
 * - A court closure never moves a booking. Bookings it overlaps are reported; new
 *   bookings into it are refused.
 */

const RUN_TRANSITIONS: Readonly<Record<ScheduleRunStatus, readonly ScheduleRunStatus[]>> = {
  DRAFT: ['APPLIED', 'DISCARDED'],
  APPLIED: [],
  DISCARDED: [],
};

/** A run is decided exactly once: DRAFT → APPLIED or DRAFT → DISCARDED. */
export function assertScheduleRunTransition(from: ScheduleRunStatus, to: ScheduleRunStatus): void {
  if (RUN_TRANSITIONS[from].includes(to)) return;
  // Terminal states answer with their own codes, so a retried apply or discard is recognisable.
  if (from === 'APPLIED') fail('SCHEDULE_RUN_APPLIED', 'Rencana jadwal ini sudah diterapkan dan tidak bisa diubah lagi.', { from, to });
  if (from === 'DISCARDED') fail('SCHEDULE_RUN_DISCARDED', 'Rencana jadwal ini sudah dibuang dan tidak bisa diubah lagi.', { from, to });
  fail('INVALID_STATE_TRANSITION', `Rencana jadwal berstatus ${from} tidak bisa diubah menjadi ${to}.`, { from, to });
}

export interface NewScheduleRun {
  readonly solver: string;
  readonly seed: number | null;
  readonly parameters: Record<string, unknown>;
  readonly metrics: Record<string, unknown>;
  readonly violations: readonly unknown[];
  /** One entry per fixture the run places (or could not place: court and time null). */
  readonly assignments: ReadonlyArray<{ readonly matchId: string; readonly courtId: string | null; readonly scheduledAt: string | null; readonly plannedDurationMinutes: number | null }>;
}

/** Test seams only. */
export interface SchedulingServiceHooks {
  /** Runs after the solver, before the run is persisted (to simulate a concurrent change). */
  readonly afterSolve?: () => Promise<void>;
  /** Runs inside the apply transaction after every write, before commit (to prove rollback). */
  readonly beforeApplyCommit?: () => Promise<void>;
}

const MAX_REPORTED_FINDINGS = 200;

/**
 * Slot searches per generated run, whatever the request asks: with the contract's cap of 3000
 * iterations this keeps one generation near 2.5 s for 256 fixtures on a development laptop
 * (it runs on the request thread; see ADR-025).
 */
const SERVER_MAX_EVALUATIONS = 60_000;

function finding(schedule: TournamentSchedule, proposal: readonly ScheduledItem[], changed: ReadonlySet<string>, violation: ScheduleViolation, severity: 'ERROR' | 'WARNING' | 'BASELINE') {
  return withoutApiCode(describeFinding(schedule, proposal, changed, violation, severity));
}

/** Above this many changed fixtures an apply publishes tournament/category events only. */
const MAX_MATCH_EVENTS = 50;

/** The solver's result as a draft run: an entry for every planned fixture, Indonesian findings. */
function draftFromResult(schedule: TournamentSchedule, scopeIds: readonly string[], result: SolverResult, elapsedMs: number, parameters: Record<string, unknown>): NewScheduleRun {
  const placed = new Map(result.assignments.map((assignment) => [assignment.itemId, assignment]));
  const changed = new Set(result.assignments.filter((assignment) => assignment.changed).map((assignment) => assignment.itemId));
  const proposal = schedule.baseline.map((item) => {
    const assignment = placed.get(item.id);
    return assignment === undefined ? { ...item, resourceId: null, interval: null } : { ...item, resourceId: assignment.resourceId, interval: { start: assignment.start, end: assignment.end } };
  });
  const unscheduledById = new Map(result.unscheduled.map((entry) => [entry.itemId, entry]));
  const assignments = scopeIds.flatMap((matchId): NewScheduleRun['assignments'][number][] => {
    const assignment = placed.get(matchId);
    if (assignment !== undefined) return [{ matchId, courtId: assignment.resourceId, scheduledAt: assignment.start, plannedDurationMinutes: assignment.durationMinutes }];
    // A live fixture with no booking is not the plan's to touch: it is left out of the run.
    if (unscheduledById.get(matchId)?.reasons.every((reason) => reason.code === 'LOCKED_UNASSIGNED') === true) return [];
    return [{ matchId, courtId: null, scheduledAt: null, plannedDurationMinutes: null }];
  });
  const scope = new Set(scopeIds);
  const unscheduled = result.unscheduled
    .filter((entry) => scope.has(entry.itemId) && !entry.reasons.every((reason) => reason.code === 'LOCKED_UNASSIGNED'))
    .map((entry) => {
      const info = schedule.fixtures.get(entry.itemId);
      return {
        matchId: entry.itemId,
        matchNumber: info?.matchNumber ?? null,
        categoryCode: info?.categoryCode ?? null,
        reasons: entry.reasons.map((reason) => ({
          code: reason.code,
          certainty: reason.certainty,
          message: describeUnscheduledReason(schedule, entry.itemId, reason),
          ...(reason.resourceIds === undefined ? {} : { courtIds: [...reason.resourceIds] }),
          ...(reason.participantIds === undefined ? {} : { playerIds: reason.participantIds.filter((id) => !id.startsWith('team:')) }),
          ...(reason.relatedItemIds === undefined ? {} : { matchIds: [...reason.relatedItemIds] }),
        })),
      };
    });
  const violations = [
    ...result.violations.map((violation) => finding(schedule, proposal, changed, violation, 'ERROR')),
    ...result.warnings.map((violation) => finding(schedule, proposal, changed, violation, 'WARNING')),
    ...result.baselineViolations.map((violation) => finding(schedule, schedule.baseline, new Set(), violation, 'BASELINE')),
  ].slice(0, MAX_REPORTED_FINDINGS);
  return {
    solver: `${SOLVER_NAME}@${SOLVER_VERSION}`,
    seed: result.seed,
    parameters: { ...parameters, options: result.options },
    metrics: {
      status: unscheduled.length === 0 ? 'COMPLETE' : 'PARTIAL',
      valid: result.valid,
      optimality: result.optimality,
      inputFingerprint: result.inputFingerprint,
      participantCoverage: result.participantCoverage,
      quality: result.quality,
      capacity: result.diagnostics.capacity,
      statistics: { ...result.statistics, elapsedMs: Math.round(elapsedMs) },
      unscheduled,
    },
    violations,
    assignments,
  };
}

export function createSchedulingService(context: ApplicationContext, hooks: SchedulingServiceHooks = {}) {
  async function tournamentOf(id: string) {
    const row = (await context.db.select({ id: tournaments.id, status: tournaments.status }).from(tournaments).where(eq(tournaments.id, id)).limit(1))[0];
    if (row === undefined) fail('NOT_FOUND', 'Turnamen tidak ditemukan', { id });
    return row;
  }

  function assertEditable(status: string) {
    if (status === 'COMPLETED') fail('TOURNAMENT_COMPLETED', 'Turnamen yang sudah selesai tidak bisa diubah');
  }

  async function settings(transaction: Transaction, tournamentId: string) {
    const schedule = await loadTournamentSchedule(transaction, tournamentId);
    const [categoryRows, closureRows] = await Promise.all([
      transaction.select({ id: tournamentCategories.id, code: tournamentCategories.code, duration: tournamentCategories.matchDurationMinutes }).from(tournamentCategories).where(eq(tournamentCategories.tournamentId, tournamentId)).orderBy(asc(tournamentCategories.displayOrder), asc(tournamentCategories.code)),
      transaction.select().from(courtUnavailability).where(eq(courtUnavailability.tournamentId, tournamentId)).orderBy(asc(courtUnavailability.startsAt), asc(courtUnavailability.id)),
    ]);
    return {
      tournamentId,
      scheduleRevision: schedule.scheduleRevision,
      matchDurationMinutes: schedule.matchDurationMinutes,
      minRestMinutes: schedule.minRestMinutes,
      bufferMinutes: schedule.bufferMinutes,
      categories: categoryRows.map((row) => ({ categoryId: row.id, code: row.code, matchDurationMinutes: row.duration, effectiveMatchDurationMinutes: row.duration ?? schedule.matchDurationMinutes })),
      sessions: schedule.sessions.map((session) => ({ id: session.id, tournamentId, label: session.label, startsAt: session.startsAt, endsAt: session.endsAt })),
      courtUnavailability: closureRows.map((row) => {
        const window = { courtId: row.courtId, startsAt: toIsoString(row.startsAt), endsAt: toIsoString(row.endsAt) };
        return { id: row.id, tournamentId, ...window, reason: row.reason, createdBy: row.createdBy, createdAt: toIsoString(row.createdAt), conflicts: bookingsDuring(schedule, window) };
      }),
      bookingsOutsideSessions: bookingsOutsideSessions(schedule),
    };
  }

  /** The scheduling protocol around one mutation; returns the refreshed settings. */
  async function mutate(tournamentId: string, expected: number | undefined, change: (transaction: Transaction) => Promise<{ action: string; entityType: string; entityId: string; beforeState?: unknown; afterState?: unknown }>, actor: Principal, requestId: string | undefined) {
    const result = await context.db.transaction(async (transaction) => {
      await lockTournamentSchedule(transaction, tournamentId);
      await assertScheduleRevision(transaction, tournamentId, expected);
      const audit = await change(transaction);
      const scheduleRevision = await bumpScheduleRevision(transaction, tournamentId);
      await writeAudit(context, transaction, actor, { ...audit, tournamentId, afterState: { ...(audit.afterState as object | undefined), scheduleRevision }, requestId });
      return settings(transaction, tournamentId);
    });
    await context.realtime.tournamentChanged(tournamentId);
    return result;
  }

  /** Sessions of one tournament may touch but not overlap. */
  async function assertSessionFits(transaction: Transaction, tournamentId: string, window: { startsAt: string; endsAt: string }, exceptId?: string) {
    if (Date.parse(window.endsAt) <= Date.parse(window.startsAt)) fail('VALIDATION_FAILED', 'Waktu selesai sesi harus setelah waktu mulai');
    const others = await transaction.select().from(tournamentSessions).where(and(eq(tournamentSessions.tournamentId, tournamentId), ...(exceptId === undefined ? [] : [ne(tournamentSessions.id, exceptId)])));
    const clash = others.find((other) => Date.parse(toIsoString(other.startsAt)) < Date.parse(window.endsAt) && Date.parse(window.startsAt) < Date.parse(toIsoString(other.endsAt)));
    if (clash !== undefined) fail('SCHEDULE_CONFLICT', `Sesi ini bertabrakan dengan sesi "${clash.label}". Sesi boleh bersambung, tetapi tidak boleh tumpang tindih.`, { sessionId: clash.id });
  }

  async function sessionRow(id: string) {
    const row = (await context.db.select().from(tournamentSessions).where(eq(tournamentSessions.id, id)).limit(1))[0];
    if (row === undefined) fail('NOT_FOUND', 'Sesi tidak ditemukan', { id });
    return row;
  }

  function runSummary(row: typeof scheduleRuns.$inferSelect, currentRevision: number) {
    return {
      id: row.id,
      tournamentId: row.tournamentId,
      status: row.status,
      solver: row.solver,
      seed: row.seed,
      parameters: row.parameters as Record<string, unknown>,
      inputHash: row.inputHash,
      baseScheduleRevision: row.baseScheduleRevision,
      metrics: row.metrics as Record<string, unknown>,
      violations: row.violations as unknown[],
      createdBy: row.createdBy,
      createdAt: toIsoString(row.createdAt),
      appliedAt: toIsoStringOrNull(row.appliedAt),
      appliedBy: row.appliedBy,
      discardedAt: toIsoStringOrNull(row.discardedAt),
      current: row.baseScheduleRevision === currentRevision,
    };
  }

  async function currentRevision(tournamentId: string) {
    const row = (await context.db.select({ revision: tournaments.scheduleRevision }).from(tournaments).where(eq(tournaments.id, tournamentId)).limit(1))[0];
    if (row === undefined) fail('NOT_FOUND', 'Turnamen tidak ditemukan');
    return row.revision;
  }

  /**
   * Stores a candidate schedule against the tournament's current scheduling inputs —
   * their revision and a hash of them — in the caller's transaction, under the schedule
   * lock. Every assignment must be an open fixture of this tournament; a schedule-locked
   * fixture is carried over exactly as it stands.
   */
  function runRecord(row: typeof scheduleRuns.$inferSelect): RunRecord {
    return {
      id: row.id,
      status: row.status,
      baseScheduleRevision: row.baseScheduleRevision,
      inputHash: row.inputHash,
      parameters: row.parameters as Record<string, unknown>,
      metrics: row.metrics as Record<string, unknown>,
    };
  }

  async function assignmentRecords(transaction: Transaction, runId: string): Promise<RunAssignmentRecord[]> {
    const rows = await transaction.select().from(scheduleRunAssignments).where(eq(scheduleRunAssignments.runId, runId));
    return rows.map((row) => ({ matchId: row.matchId, courtId: row.courtId, scheduledAt: toIsoStringOrNull(row.scheduledAt), plannedDurationMinutes: row.plannedDurationMinutes, locked: row.locked }));
  }

  function validationOf(row: typeof scheduleRuns.$inferSelect, evaluation: RunEvaluation) {
    return {
      runId: row.id,
      runStatus: row.status,
      eligible: evaluation.eligible,
      stale: evaluation.stale,
      baseScheduleRevision: row.baseScheduleRevision,
      currentScheduleRevision: evaluation.currentScheduleRevision,
      blockers: evaluation.blockers,
      conflicts: evaluation.conflicts,
      warnings: evaluation.warnings,
      needsConfirmation: evaluation.needsConfirmation,
      participantCoverage: evaluation.participantCoverage,
      unresolvedMatchIds: evaluation.unresolvedMatchIds,
      lockedConflictMatchIds: evaluation.lockedConflictMatchIds,
      missingMatchIds: evaluation.missingMatchIds,
      checkedAt: context.now().toISOString(),
      summary: evaluation.summary,
    };
  }

  /** A run and the live schedule from one consistent, read-only snapshot. No locks. */
  /** What is running now (server clock): every review and apply checks against it. */
  function liveContext(schedule: TournamentSchedule) {
    const asOf = context.now().toISOString();
    return { reservations: liveReservations(schedule, projectTournament(schedule, asOf)), asOf };
  }

  async function review(id: string) {
    return context.db.transaction(async (transaction) => {
      const row = (await transaction.select().from(scheduleRuns).where(eq(scheduleRuns.id, id)).limit(1))[0];
      if (row === undefined) fail('NOT_FOUND', 'Rencana jadwal tidak ditemukan', { id });
      const schedule = await loadTournamentSchedule(transaction, row.tournamentId);
      const evaluation = evaluateRun(schedule, runRecord(row), await assignmentRecords(transaction, id), liveContext(schedule));
      return { row, schedule, evaluation };
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
  }

  async function persistRun(transaction: Transaction, schedule: TournamentSchedule, run: NewScheduleRun, actor: Principal, requestId: string | undefined) {
    const tournamentId = schedule.tournamentId;
    const open = new Map(schedule.baseline.map((item) => [item.id, item]));
    const seen = new Set<string>();
    for (const assignment of run.assignments) {
      const item = open.get(assignment.matchId);
      if (item === undefined) fail('VALIDATION_FAILED', 'Rencana jadwal hanya boleh berisi pertandingan turnamen ini yang belum dimulai', { matchId: assignment.matchId });
      if (seen.has(assignment.matchId)) fail('VALIDATION_FAILED', 'Satu pertandingan muncul dua kali dalam rencana jadwal', { matchId: assignment.matchId });
      seen.add(assignment.matchId);
      if (item.locked === true && (assignment.courtId !== (item.resourceId ?? null) || assignment.scheduledAt === null || item.interval === null || item.interval === undefined || Date.parse(assignment.scheduledAt) !== Date.parse(item.interval.start))) {
        fail('SCHEDULE_LOCKED', 'Rencana jadwal mengubah pertandingan yang jadwalnya dikunci', { matchId: assignment.matchId });
      }
    }
    const id = context.id();
    const [row] = await transaction.insert(scheduleRuns).values({
      id,
      tournamentId,
      solver: run.solver,
      seed: run.seed,
      parameters: run.parameters,
      inputHash: planningInputHash(schedule),
      baseScheduleRevision: schedule.scheduleRevision,
      metrics: run.metrics,
      violations: [...run.violations],
      createdBy: actor.id,
    }).returning();
    if (run.assignments.length > 0) {
      await transaction.insert(scheduleRunAssignments).values(run.assignments.map((assignment) => ({
        id: context.id(),
        runId: id,
        tournamentId,
        matchId: assignment.matchId,
        courtId: assignment.courtId,
        scheduledAt: assignment.scheduledAt,
        plannedDurationMinutes: assignment.plannedDurationMinutes,
        locked: open.get(assignment.matchId)?.locked === true,
      })));
    }
    await writeAudit(context, transaction, actor, { action: 'CREATE_SCHEDULE_RUN', entityType: 'SCHEDULE_RUN', entityId: id, tournamentId, afterState: { solver: run.solver, seed: run.seed, baseScheduleRevision: schedule.scheduleRevision, assignments: run.assignments.length }, requestId });
    return runSummary(row!, schedule.scheduleRevision);
  }

  return {
    async getSettings(tournamentId: string) {
      await tournamentOf(tournamentId);
      return context.db.transaction((transaction) => settings(transaction, tournamentId));
    },

    async updateSettings(tournamentId: string, input: UpdateSchedulingSettingsRequest, actor: Principal, requestId?: string) {
      assertEditable((await tournamentOf(tournamentId)).status);
      return mutate(tournamentId, input.expectedScheduleRevision, async (transaction) => {
        const [before] = await transaction.select({ minRestMinutes: tournaments.minRestMinutes, bufferMinutes: tournaments.scheduleBufferMinutes }).from(tournaments).where(eq(tournaments.id, tournamentId));
        const [after] = await transaction.update(tournaments).set({
          ...(input.minRestMinutes === undefined ? {} : { minRestMinutes: input.minRestMinutes }),
          ...(input.bufferMinutes === undefined ? {} : { scheduleBufferMinutes: input.bufferMinutes }),
          updatedAt: context.now().toISOString(),
        }).where(eq(tournaments.id, tournamentId)).returning({ minRestMinutes: tournaments.minRestMinutes, bufferMinutes: tournaments.scheduleBufferMinutes });
        return { action: 'UPDATE_SCHEDULING_SETTINGS', entityType: 'TOURNAMENT', entityId: tournamentId, beforeState: before, afterState: after };
      }, actor, requestId);
    },

    async createSession(tournamentId: string, input: CreateTournamentSessionRequest, actor: Principal, requestId?: string) {
      assertEditable((await tournamentOf(tournamentId)).status);
      return mutate(tournamentId, input.expectedScheduleRevision, async (transaction) => {
        await assertSessionFits(transaction, tournamentId, input);
        const [row] = await transaction.insert(tournamentSessions).values({ id: context.id(), tournamentId, label: input.label, startsAt: input.startsAt, endsAt: input.endsAt }).returning();
        return { action: 'CREATE_SESSION', entityType: 'TOURNAMENT_SESSION', entityId: row!.id, afterState: { label: input.label, startsAt: input.startsAt, endsAt: input.endsAt } };
      }, actor, requestId);
    },

    async updateSession(id: string, input: UpdateTournamentSessionRequest, actor: Principal, requestId?: string) {
      const existing = await sessionRow(id);
      assertEditable((await tournamentOf(existing.tournamentId)).status);
      return mutate(existing.tournamentId, input.expectedScheduleRevision, async (transaction) => {
        const [before] = await transaction.select().from(tournamentSessions).where(eq(tournamentSessions.id, id)).for('update');
        if (before === undefined) fail('NOT_FOUND', 'Sesi tidak ditemukan', { id });
        const next = {
          label: input.label ?? before.label,
          startsAt: input.startsAt ?? toIsoString(before.startsAt),
          endsAt: input.endsAt ?? toIsoString(before.endsAt),
        };
        await assertSessionFits(transaction, before.tournamentId, next, id);
        await transaction.update(tournamentSessions).set({ ...next, updatedAt: context.now().toISOString() }).where(eq(tournamentSessions.id, id));
        return { action: 'UPDATE_SESSION', entityType: 'TOURNAMENT_SESSION', entityId: id, beforeState: { label: before.label, startsAt: toIsoString(before.startsAt), endsAt: toIsoString(before.endsAt) }, afterState: next };
      }, actor, requestId);
    },

    async deleteSession(id: string, input: ScheduleRevisionGuard, actor: Principal, requestId?: string) {
      const existing = await sessionRow(id);
      assertEditable((await tournamentOf(existing.tournamentId)).status);
      return mutate(existing.tournamentId, input.expectedScheduleRevision, async (transaction) => {
        const [before] = await transaction.delete(tournamentSessions).where(eq(tournamentSessions.id, id)).returning();
        if (before === undefined) fail('NOT_FOUND', 'Sesi tidak ditemukan', { id });
        return { action: 'DELETE_SESSION', entityType: 'TOURNAMENT_SESSION', entityId: id, beforeState: { label: before.label, startsAt: toIsoString(before.startsAt), endsAt: toIsoString(before.endsAt) } };
      }, actor, requestId);
    },

    async createCourtUnavailability(courtId: string, input: CreateCourtUnavailabilityRequest, actor: Principal, requestId?: string) {
      const court = (await context.db.select({ tournamentId: courts.tournamentId }).from(courts).where(and(eq(courts.id, courtId), isNull(courts.deletedAt))).limit(1))[0];
      if (court === undefined) fail('NOT_FOUND', 'Lapangan tidak ditemukan');
      assertEditable((await tournamentOf(court.tournamentId)).status);
      return mutate(court.tournamentId, input.expectedScheduleRevision, async (transaction) => {
        // The court may have been removed while this request waited for the lock.
        const live = await transaction.select({ id: courts.id }).from(courts).where(and(eq(courts.id, courtId), isNull(courts.deletedAt))).limit(1);
        if (live.length === 0) fail('NOT_FOUND', 'Lapangan tidak ditemukan');
        const id = context.id();
        await transaction.insert(courtUnavailability).values({ id, tournamentId: court.tournamentId, courtId, startsAt: input.startsAt, endsAt: input.endsAt, reason: input.reason, createdBy: actor.id });
        return { action: 'CREATE_COURT_UNAVAILABILITY', entityType: 'COURT_UNAVAILABILITY', entityId: id, afterState: { courtId, startsAt: input.startsAt, endsAt: input.endsAt, reason: input.reason } };
      }, actor, requestId);
    },

    async deleteCourtUnavailability(id: string, input: ScheduleRevisionGuard, actor: Principal, requestId?: string) {
      const existing = (await context.db.select().from(courtUnavailability).where(eq(courtUnavailability.id, id)).limit(1))[0];
      if (existing === undefined) fail('NOT_FOUND', 'Penutupan lapangan tidak ditemukan', { id });
      assertEditable((await tournamentOf(existing.tournamentId)).status);
      return mutate(existing.tournamentId, input.expectedScheduleRevision, async (transaction) => {
        const [before] = await transaction.delete(courtUnavailability).where(eq(courtUnavailability.id, id)).returning();
        if (before === undefined) fail('NOT_FOUND', 'Penutupan lapangan tidak ditemukan', { id });
        return { action: 'DELETE_COURT_UNAVAILABILITY', entityType: 'COURT_UNAVAILABILITY', entityId: id, beforeState: { courtId: before.courtId, startsAt: toIsoString(before.startsAt), endsAt: toIsoString(before.endsAt), reason: before.reason } };
      }, actor, requestId);
    },

    // -------------------------------------------------------------------------
    // Draft schedule runs: generated by the solver (Phase S3), stored and read here;
    // applying one is Phase S4. A run never writes `matches`.
    // -------------------------------------------------------------------------

    /**
     * Stores a candidate schedule against the tournament's current scheduling inputs —
     * their revision and a hash of them — so it can be reproduced and, later, refused if
     * the inputs have moved on. Every assignment must be an open fixture of this
     * tournament; a schedule-locked fixture is carried over exactly as it stands.
     * Drafts are not scheduling inputs, so this does not move the schedule revision.
     */
    async createRun(tournamentId: string, run: NewScheduleRun, actor: Principal, requestId?: string) {
      return context.db.transaction(async (transaction) => {
        await lockTournamentSchedule(transaction, tournamentId);
        const schedule = await loadTournamentSchedule(transaction, tournamentId);
        return persistRun(transaction, schedule, run, actor, requestId);
      });
    },

    /**
     * Plans a DRAFT run with the scheduling solver (Phase S3). Public bookings never
     * change and the schedule revision does not move.
     *
     * 1. Snapshot: the scheduling inputs, read in one REPEATABLE READ, read-only
     *    transaction — one consistent view, and no lock held while solving.
     * 2. Solve outside any transaction (CPU only, bounded by the search budget).
     * 3. Persist under the schedule lock, only if the inputs are still exactly those of
     *    the snapshot: the same revision and the same planning-input hash (which also
     *    covers results and knockout advancement, which do not move the revision).
     *    Otherwise `STALE_REVISION`: the plan is dropped rather than stored against
     *    inputs it never saw.
     */
    async generateRun(tournamentId: string, input: GenerateScheduleRunRequest, actor: Principal, requestId?: string) {
      assertEditable((await tournamentOf(tournamentId)).status);
      const snapshot = await context.db.transaction((transaction) => loadTournamentSchedule(transaction, tournamentId), { isolationLevel: 'repeatable read', accessMode: 'read only' });
      if (input.expectedScheduleRevision !== undefined && input.expectedScheduleRevision !== snapshot.scheduleRevision) {
        fail('STALE_REVISION', 'Jadwal turnamen sudah diubah dari tempat lain. Muat ulang lalu coba lagi.', { expectedScheduleRevision: input.expectedScheduleRevision, actualScheduleRevision: snapshot.scheduleRevision });
      }
      if (input.categoryIds !== undefined) {
        const wanted = [...new Set(input.categoryIds)];
        const known = await context.db.select({ id: tournamentCategories.id }).from(tournamentCategories).where(and(eq(tournamentCategories.tournamentId, tournamentId), inArray(tournamentCategories.id, wanted)));
        if (known.length !== wanted.length) fail('NOT_FOUND', 'Satu atau lebih kategori bukan milik turnamen ini');
      }
      for (const courtId of input.courtIds ?? []) {
        if (!snapshot.courtNames.has(courtId)) fail('NOT_FOUND', 'Satu atau lebih lapangan bukan milik turnamen ini');
      }
      if (snapshot.resources.length === 0) fail('VALIDATION_FAILED', 'Turnamen belum punya lapangan. Tambahkan lapangan dulu sebelum membuat rencana jadwal.');

      const scope = {
        startAt: input.startAt ?? context.now().toISOString(),
        endAt: input.endAt ?? null,
        categoryIds: input.categoryIds === undefined ? null : [...new Set(input.categoryIds)].sort(),
        courtIds: input.courtIds === undefined ? null : [...new Set(input.courtIds)].sort(),
        keepExistingBookings: input.keepExistingBookings === true,
      };
      const built = buildTournamentSolverInput(snapshot, scope);
      const weights = input.weights === undefined ? undefined : Object.fromEntries(Object.entries(input.weights).filter(([, value]) => value !== undefined));
      const started = performance.now();
      const result = generateSchedule(built.input, {
        seed: input.seed ?? 1,
        keepExistingAssignments: scope.keepExistingBookings,
        ...(input.provisionalParticipants === undefined ? {} : { provisionalParticipants: input.provisionalParticipants }),
        ...(input.granularityMinutes === undefined ? {} : { granularityMinutes: input.granularityMinutes }),
        budget: { maxEvaluations: SERVER_MAX_EVALUATIONS, ...(input.maxIterations === undefined ? {} : { maxIterations: input.maxIterations }) },
        ...(weights === undefined ? {} : { weights }),
      });
      const elapsedMs = performance.now() - started;
      if (result.status === 'INVALID_INPUT') {
        fail('INTERNAL_ERROR', 'Data jadwal turnamen tidak konsisten, rencana jadwal tidak bisa dibuat.', { issues: result.inputIssues.slice(0, 20) });
      }
      const run = draftFromResult(snapshot, built.scopeIds, result, elapsedMs, { scope: { ...scope, horizon: built.horizon } });
      await hooks.afterSolve?.();

      const snapshotHash = planningInputHash(snapshot);
      const summary = await context.db.transaction(async (transaction) => {
        await lockTournamentSchedule(transaction, tournamentId);
        const current = await loadTournamentSchedule(transaction, tournamentId);
        if (current.scheduleRevision !== snapshot.scheduleRevision || planningInputHash(current) !== snapshotHash) {
          fail('STALE_REVISION', 'Data jadwal berubah saat rencana sedang dibuat. Buat ulang rencana jadwal.', { baseScheduleRevision: snapshot.scheduleRevision, actualScheduleRevision: current.scheduleRevision });
        }
        return persistRun(transaction, current, run, actor, requestId);
      });
      return this.getRun(summary.id);
    },


    /**
     * The run beside the live schedule: per fixture, what it would become (Phase S4).
     * Read-only, from one consistent snapshot; nothing public changes.
     */
    async previewRun(id: string) {
      const { row, schedule, evaluation } = await review(id);
      return { ...runSummary(row, schedule.scheduleRevision), fixtures: evaluation.fixtures, counts: evaluation.counts, validation: validationOf(row, evaluation) };
    },

    /**
     * Checks the run against the live schedule now, without writing anything. Advisory:
     * apply re-checks everything under the schedule lock, so this never promises success.
     */
    async validateRun(id: string) {
      const { row, evaluation } = await review(id);
      return validationOf(row, evaluation);
    },

    /**
     * Applies a DRAFT run atomically (Phase S4). One transaction:
     *
     * 1. the tournament's schedule lock, then the run row (`FOR UPDATE`): concurrent
     *    applies, discards and manual bookings of this tournament are serialised;
     * 2. DRAFT only (a retried apply answers `SCHEDULE_RUN_APPLIED` and changes nothing);
     * 3. the organiser's `expectedScheduleRevision` must still be current;
     * 4. every fixture of the run is row-locked (in id order) before the live state is
     *    read, so scoring cannot start one of them half-way through the check;
     * 5. the live scheduling state is rebuilt and the run re-evaluated: base revision
     *    and planning-input hash (stale otherwise), fixtures still open, none missing,
     *    locks and live matches unchanged, durations unchanged, and every hard
     *    constraint of the complete proposal re-validated before any row is written —
     *    so swapping two bookings never trips over an intermediate state;
     * 6. a PARTIAL run is refused; advisories need `acknowledgeWarnings`;
     * 7. the changed bookings are written (a tie's rubbers follow it), the schedule
     *    revision moves once if anything changed, the run becomes APPLIED, one audit row
     *    records every before/after booking;
     * 8. after commit only: realtime notifications.
     */
    async applyRun(id: string, input: ApplyScheduleRunRequest, actor: Principal, requestId?: string) {
      const head = (await context.db.select({ tournamentId: scheduleRuns.tournamentId }).from(scheduleRuns).where(eq(scheduleRuns.id, id)).limit(1))[0];
      if (head === undefined) fail('NOT_FOUND', 'Rencana jadwal tidak ditemukan', { id });
      assertEditable((await tournamentOf(head.tournamentId)).status);
      const outcome = await context.db.transaction(async (transaction) => {
        await lockTournamentSchedule(transaction, head.tournamentId);
        const [row] = await transaction.select().from(scheduleRuns).where(eq(scheduleRuns.id, id)).for('update');
        if (row === undefined) fail('NOT_FOUND', 'Rencana jadwal tidak ditemukan', { id });
        assertScheduleRunTransition(row.status, 'APPLIED');
        const previousScheduleRevision = await assertScheduleRevision(transaction, row.tournamentId, input.expectedScheduleRevision);
        const assignments = await assignmentRecords(transaction, id);
        const matchIds = [...new Set(assignments.map((assignment) => assignment.matchId))].sort();
        if (matchIds.length > 0) await transaction.select({ id: matches.id }).from(matches).where(inArray(matches.id, matchIds)).orderBy(asc(matches.id)).for('update');

        const schedule = await loadTournamentSchedule(transaction, row.tournamentId);
        // Re-checked against what is running right now (server clock), not only the published plan.
        const evaluation = evaluateRun(schedule, runRecord(row), assignments, liveContext(schedule));
        if (!evaluation.eligible) {
          const first = evaluation.blockers[0]!;
          throw new ApplicationError(first.code, first.message, { blockers: evaluation.blockers, conflicts: evaluation.conflicts.slice(0, 20), baseScheduleRevision: row.baseScheduleRevision, currentScheduleRevision: evaluation.currentScheduleRevision });
        }
        if (evaluation.needsConfirmation && input.acknowledgeWarnings !== true) {
          fail('SCHEDULE_RUN_NEEDS_CONFIRMATION', `Rencana ini punya ${evaluation.warnings.length} kemungkinan bentrok peserta babak gugur yang belum diketahui. Konfirmasi untuk tetap menerapkannya; jadwal itu tetap perlu dicek setelah pemenangnya diketahui.`, { warnings: evaluation.warnings.slice(0, 20) });
        }

        const now = context.now().toISOString();
        const currentOf = new Map(evaluation.fixtures.map((fixture) => [fixture.matchId, fixture.current]));
        const rubberIds: string[] = [];
        const categoryIds = new Set<string>();
        for (const change of evaluation.changes) {
          const written = await transaction.update(matches)
            .set({ courtId: change.courtId, scheduledAt: change.scheduledAt, plannedDurationMinutes: change.plannedDurationMinutes, revision: sql`${matches.revision} + 1`, updatedAt: now })
            .where(and(eq(matches.id, change.matchId), inArray(matches.status, ['SCHEDULED', 'READY']), isNull(matches.scheduleLockedAt)))
            .returning({ kind: matches.kind, categoryId: matches.categoryId });
          // The row is locked and was just re-checked, so this cannot happen; refuse rather than half-apply.
          if (written.length !== 1) fail('SCHEDULE_RUN_STALE', 'Pertandingan dalam rencana berubah saat rencana diterapkan. Buat ulang rencana jadwal.', { matchId: change.matchId });
          categoryIds.add(written[0]!.categoryId);
          if (written[0]!.kind === 'TIE') {
            const rubbers = await transaction.update(matches)
              .set({ courtId: change.courtId, scheduledAt: change.scheduledAt, revision: sql`${matches.revision} + 1`, updatedAt: now })
              .where(and(eq(matches.parentMatchId, change.matchId), inArray(matches.status, [...OPEN_MATCH_STATUSES])))
              .returning({ id: matches.id });
            rubberIds.push(...rubbers.map((rubber) => rubber.id));
          }
        }
        const changedMatchIds = evaluation.changes.map((change) => change.matchId);
        const scheduleRevision = changedMatchIds.length === 0 ? previousScheduleRevision : await bumpScheduleRevision(transaction, row.tournamentId);
        const [after] = await transaction.update(scheduleRuns).set({ status: 'APPLIED', appliedAt: now, appliedBy: actor.id }).where(eq(scheduleRuns.id, id)).returning();
        await writeAudit(context, transaction, actor, {
          action: 'APPLY_SCHEDULE_RUN',
          entityType: 'SCHEDULE_RUN',
          entityId: id,
          tournamentId: row.tournamentId,
          beforeState: { status: row.status, scheduleRevision: previousScheduleRevision },
          afterState: {
            status: 'APPLIED',
            solver: row.solver,
            seed: row.seed,
            baseScheduleRevision: row.baseScheduleRevision,
            previousScheduleRevision,
            scheduleRevision,
            appliedAt: now,
            changedCount: changedMatchIds.length,
            changes: evaluation.changes.map((change) => ({ matchId: change.matchId, before: currentOf.get(change.matchId) ?? null, after: { courtId: change.courtId, scheduledAt: change.scheduledAt, plannedDurationMinutes: change.plannedDurationMinutes } })),
            rubberIds,
            participantCoverage: evaluation.participantCoverage,
            acknowledgedWarnings: evaluation.warnings.length,
          },
          requestId,
        });
        await hooks.beforeApplyCommit?.();
        return {
          result: {
            run: runSummary(after!, scheduleRevision),
            previousScheduleRevision,
            scheduleRevision,
            changedMatchIds,
            warnings: evaluation.warnings,
            participantCoverage: evaluation.participantCoverage,
          },
          tournamentId: row.tournamentId,
          categoryIds: [...categoryIds].sort(),
          touched: [...changedMatchIds, ...rubberIds],
        };
      });

      // After commit only. One tournament event, one per affected category, and per-match
      // events only while the burst stays small (match pages also follow their category).
      if (outcome.touched.length > 0) {
        await context.realtime.tournamentChanged(outcome.tournamentId);
        for (const categoryId of outcome.categoryIds) await context.realtime.categoryChanged(categoryId);
        if (outcome.touched.length <= MAX_MATCH_EVENTS) for (const matchId of outcome.touched) await context.realtime.matchChanged(matchId);
      }
      return outcome.result;
    },

    /**
     * Throws a draft away. Takes the same locks as apply (schedule lock, then the run
     * row), so an apply and a discard of one run resolve in a fixed order: whichever
     * comes second sees the first's decision and is refused.
     */
    async discardRun(id: string, actor: Principal, requestId?: string) {
      const head = (await context.db.select({ tournamentId: scheduleRuns.tournamentId }).from(scheduleRuns).where(eq(scheduleRuns.id, id)).limit(1))[0];
      if (head === undefined) fail('NOT_FOUND', 'Rencana jadwal tidak ditemukan', { id });
      return context.db.transaction(async (transaction) => {
        await lockTournamentSchedule(transaction, head.tournamentId);
        const [before] = await transaction.select().from(scheduleRuns).where(eq(scheduleRuns.id, id)).for('update');
        if (before === undefined) fail('NOT_FOUND', 'Rencana jadwal tidak ditemukan', { id });
        assertScheduleRunTransition(before.status, 'DISCARDED');
        const [after] = await transaction.update(scheduleRuns).set({ status: 'DISCARDED', discardedAt: context.now().toISOString() }).where(eq(scheduleRuns.id, id)).returning();
        await writeAudit(context, transaction, actor, { action: 'DISCARD_SCHEDULE_RUN', entityType: 'SCHEDULE_RUN', entityId: id, tournamentId: before.tournamentId, beforeState: { status: before.status }, afterState: { status: 'DISCARDED' }, requestId });
        return runSummary(after!, await currentRevision(before.tournamentId));
      });
    },

    /**
     * The planner's board (Phase S5): every non-rubber fixture with its booking, its
     * effective length, lock and movability, team names and the tournament's courts and
     * timezone, plus the newest run — read from one consistent snapshot. Read-only.
     */
    async getBoard(tournamentId: string) {
      await tournamentOf(tournamentId);
      return context.db.transaction(async (transaction) => {
        const schedule = await loadTournamentSchedule(transaction, tournamentId);
        const [tournament] = await transaction.select({ name: tournaments.name }).from(tournaments).where(eq(tournaments.id, tournamentId));
        const categoryIds = [...new Set([...schedule.fixtures.values()].map((info) => info.categoryId))];
        const [rows, teamRows, courtRows, latest] = await Promise.all([
          transaction.select().from(matches).where(and(eq(matches.tournamentId, tournamentId), ne(matches.kind, 'RUBBER'))),
          categoryIds.length === 0 ? [] : transaction.select({ id: teams.id, name: teams.displayName }).from(teams).where(inArray(teams.categoryId, categoryIds)),
          transaction.select().from(courts).where(and(eq(courts.tournamentId, tournamentId), isNull(courts.deletedAt))).orderBy(asc(courts.displayOrder), asc(courts.name)),
          transaction.select().from(scheduleRuns).where(eq(scheduleRuns.tournamentId, tournamentId)).orderBy(desc(scheduleRuns.createdAt), desc(scheduleRuns.id)).limit(1),
        ]);
        const teamName = new Map(teamRows.map((team) => [team.id, team.name]));
        const fixtures = rows.flatMap((row) => {
          const info = schedule.fixtures.get(row.id);
          if (info === undefined || row.kind === 'RUBBER') return [];
          const notStarted = row.status === 'SCHEDULED' || row.status === 'READY';
          const locked = row.scheduleLockedAt !== null;
          return [{
            matchId: row.id,
            matchNumber: row.matchNumber,
            categoryId: row.categoryId,
            categoryCode: info.categoryCode,
            roundNumber: row.roundNumber,
            roundLabel: row.roundLabel,
            kind: row.kind as 'SINGLE' | 'TIE',
            status: row.status,
            homeLabel: row.homeTeamId === null ? null : teamName.get(row.homeTeamId) ?? null,
            awayLabel: row.awayTeamId === null ? null : teamName.get(row.awayTeamId) ?? null,
            courtId: row.courtId,
            scheduledAt: toIsoStringOrNull(row.scheduledAt),
            durationMinutes: info.durationMinutes,
            durationCaptured: row.plannedDurationMinutes !== null,
            rubbers: info.rubbers,
            scheduleLockedAt: toIsoStringOrNull(row.scheduleLockedAt),
            movable: notStarted && !locked,
            lockable: notStarted && !locked && row.courtId !== null && row.scheduledAt !== null,
          }];
        }).sort((left, right) => left.matchNumber - right.matchNumber || (left.categoryCode < right.categoryCode ? -1 : 1));
        return {
          tournamentId,
          tournamentName: tournament!.name,
          timezone: schedule.timezone,
          scheduleRevision: schedule.scheduleRevision,
          courts: courtRows.map((court) => ({ id: court.id, name: court.name, displayOrder: court.displayOrder, status: court.status })),
          fixtures,
          latestRun: latest[0] === undefined ? null : runSummary(latest[0], schedule.scheduleRevision),
        };
      }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
    },

    /**
     * Live state and impact (Phase S6), computed now from one consistent snapshot and the
     * server clock. Read-only and cheap (no solver): safe to call after every event.
     */
    async getLive(tournamentId: string) {
      await tournamentOf(tournamentId);
      return context.db.transaction(async (transaction) => {
        const schedule = await loadTournamentSchedule(transaction, tournamentId);
        const asOf = context.now().toISOString();
        const projection = projectTournament(schedule, asOf);
        const reservations = liveReservations(schedule, projection);
        const affected = affectedFixtures(schedule, reservations, asOf);
        const categoryIds = [...new Set([...schedule.fixtures.values()].map((info) => info.categoryId))];
        const [rows, teamRows, courtRows] = await Promise.all([
          transaction.select({ id: matches.id, homeTeamId: matches.homeTeamId, awayTeamId: matches.awayTeamId }).from(matches).where(and(eq(matches.tournamentId, tournamentId), ne(matches.kind, 'RUBBER'))),
          categoryIds.length === 0 ? [] : transaction.select({ id: teams.id, name: teams.displayName }).from(teams).where(inArray(teams.categoryId, categoryIds)),
          transaction.select().from(courts).where(and(eq(courts.tournamentId, tournamentId), isNull(courts.deletedAt))).orderBy(asc(courts.displayOrder), asc(courts.name)),
        ]);
        const teamName = new Map(teamRows.map((team) => [team.id, team.name]));
        const sides = new Map(rows.map((row) => [row.id, row]));
        const lifecycle = { NOT_STARTED: 'SCHEDULED_NOT_STARTED', RUNNING: 'RUNNING', COMPLETED: 'COMPLETED', CANCELLED: 'CANCELLED' } as const;
        const fixtures = projection.items.flatMap((item) => {
          const info = schedule.fixtures.get(item.id);
          if (info === undefined) return [];
          const side = sides.get(item.id);
          return [{
            matchId: item.id,
            matchNumber: info.matchNumber,
            categoryCode: info.categoryCode,
            roundLabel: info.roundLabel,
            kind: info.kind as 'SINGLE' | 'TIE',
            homeLabel: side?.homeTeamId ? teamName.get(side.homeTeamId) ?? null : null,
            awayLabel: side?.awayTeamId ? teamName.get(side.awayTeamId) ?? null : null,
            lifecycle: lifecycle[item.state],
            operational: item.operational,
            courtId: item.resourceId,
            scheduleLocked: info.scheduleLocked,
            plannedStart: item.plannedStart,
            plannedEnd: item.plannedEnd,
            actualStart: item.actualStart,
            actualEnd: item.actualEnd,
            projectedStart: item.projectedStart,
            projectedEnd: item.projectedEnd,
            estimated: item.estimated,
            plannedDurationMinutes: item.plannedDurationMinutes,
            elapsedMinutes: item.elapsedMinutes,
            remainingMinutes: item.remainingMinutes,
            startDelayMinutes: item.startDelayMinutes,
          }];
        }).sort((left, right) => left.matchNumber - right.matchNumber || (left.categoryCode < right.categoryCode ? -1 : 1));
        const findings = projection.findings.map((finding) => ({
          code: finding.code,
          severity: finding.severity,
          message: describeLiveFinding(schedule, finding),
          matchIds: [...finding.itemIds],
          ...(finding.resourceId === undefined ? {} : { courtId: finding.resourceId }),
          ...(finding.participantIds === undefined ? {} : { playerIds: finding.participantIds.filter((id) => !id.startsWith('team:')) }),
          ...(finding.minutes === undefined ? {} : { minutes: finding.minutes }),
        }));
        const occupancy = new Map(projection.resources.map((resource) => [resource.resourceId, resource]));
        const risky = findings.some((finding) => finding.severity !== 'INFO');
        const recommendation = affected.size > 0
          ? { action: 'REPLAN' as const, strategy: 'MINIMAL_DISRUPTION' as const, message: `${affected.size} jadwal tidak bisa berjalan seperti yang terbit. Buat rencana ulang "minim gangguan": hanya jadwal itu yang dipindah, yang lain tetap.` }
          : risky
            ? { action: 'MONITOR' as const, strategy: null, message: 'Ada keterlambatan, tetapi jadwal yang terbit masih bisa berjalan. Pantau terus; analisis diperbarui setiap ada perubahan.' }
            : { action: 'NONE' as const, strategy: null, message: 'Jadwal berjalan sesuai rencana.' };
        return {
          tournamentId,
          timezone: schedule.timezone,
          asOf,
          scheduleRevision: schedule.scheduleRevision,
          policy: { ...LIVE_POLICY },
          summary: projection.summary,
          fixtures,
          findings,
          courts: courtRows.map((court) => {
            const resource = occupancy.get(court.id);
            return { courtId: court.id, courtName: court.name, status: court.status, runningMatchId: resource?.runningItemId ?? null, projectedReleaseAt: resource?.projectedReleaseAt ?? null, estimated: resource?.estimated ?? false, nextMatchId: resource?.nextItemId ?? null };
          }),
          unresolvedMatchIds: [...projection.unresolvedItemIds],
          affectedMatchIds: [...affected].sort(),
          recommendation,
        };
      }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
    },

    /**
     * A live replan (Phase S6): a DRAFT run planned from what is actually happening, never
     * applied by itself. Running matches are fixed reservations at their real start and
     * projected end; locked, finished and cancelled fixtures stay; new times start no
     * earlier than now (server clock).
     *
     * - MINIMAL_DISRUPTION: first only the bookings that cannot stand move (everything
     *   else is kept exactly); if that leaves any fixture unplaced, every future booking
     *   may move, still weighted heavily against changes and shifts.
     * - OPTIMIZE_REMAINING: every future booking may move, weighted for a good finish.
     *
     * Persisted like any run (same snapshot/hash guard), applied and discarded through the
     * same S4 endpoints, which re-check it against the live state at that moment.
     */
    async generateLiveReplan(tournamentId: string, input: GenerateLiveReplanRequest, actor: Principal, requestId?: string) {
      assertEditable((await tournamentOf(tournamentId)).status);
      const snapshot = await context.db.transaction((transaction) => loadTournamentSchedule(transaction, tournamentId), { isolationLevel: 'repeatable read', accessMode: 'read only' });
      if (input.expectedScheduleRevision !== undefined && input.expectedScheduleRevision !== snapshot.scheduleRevision) {
        fail('STALE_REVISION', 'Jadwal turnamen sudah diubah dari tempat lain. Muat ulang lalu coba lagi.', { expectedScheduleRevision: input.expectedScheduleRevision, actualScheduleRevision: snapshot.scheduleRevision });
      }
      if (snapshot.resources.length === 0) fail('VALIDATION_FAILED', 'Turnamen belum punya lapangan.');
      const asOf = context.now().toISOString();
      const projection = projectTournament(snapshot, asOf);
      const reservations = liveReservations(snapshot, projection);
      const affected = affectedFixtures(snapshot, reservations, asOf);
      const weights = STRATEGY_WEIGHTS[input.strategy];
      const solve = (movable: ReadonlySet<string> | 'ALL') => {
        const built = buildLiveReplanInput(snapshot, reservations, asOf, movable);
        const started = performance.now();
        const result = generateSchedule(built.input, {
          seed: input.seed ?? 1,
          weights,
          budget: { maxEvaluations: SERVER_MAX_EVALUATIONS, ...(input.maxIterations === undefined ? {} : { maxIterations: input.maxIterations }) },
        });
        if (result.status === 'INVALID_INPUT') fail('INTERNAL_ERROR', 'Data jadwal turnamen tidak konsisten, rencana ulang tidak bisa dibuat.', { issues: result.inputIssues.slice(0, 20) });
        const scope = new Set(built.scopeIds);
        const unplaced = result.unscheduled.filter((entry) => scope.has(entry.itemId) && !entry.reasons.every((reason) => reason.code === 'LOCKED_UNASSIGNED'));
        return { built, result, elapsedMs: performance.now() - started, complete: unplaced.length === 0 };
      };
      let stage: 'AFFECTED_ONLY' | 'ALL_FUTURE' = input.strategy === 'MINIMAL_DISRUPTION' ? 'AFFECTED_ONLY' : 'ALL_FUTURE';
      let solved = solve(stage === 'AFFECTED_ONLY' ? affected : 'ALL');
      if (stage === 'AFFECTED_ONLY' && !solved.complete) {
        stage = 'ALL_FUTURE';
        solved = solve('ALL');
      }
      const { built, result, elapsedMs } = solved;
      const run = draftFromResult(snapshot, built.scopeIds, result, elapsedMs, {
        mode: 'LIVE',
        strategy: input.strategy,
        reason: input.reason ?? null,
        asOf,
        scope: { startAt: asOf, endAt: built.horizon.end, categoryIds: null, courtIds: null, keepExistingBookings: false, horizon: built.horizon },
        reservations: [...reservations.running].map(([matchId, reserved]) => ({ matchId, ...reserved })),
      });
      // Running fixtures keep their published booking in the run: their reservation was only an input.
      const assignments = run.assignments.flatMap((assignment) => {
        if (!reservations.running.has(assignment.matchId)) return [assignment];
        const info = snapshot.fixtures.get(assignment.matchId)!;
        return info.courtId === null || info.scheduledAt === null ? [] : [{ matchId: assignment.matchId, courtId: info.courtId, scheduledAt: info.scheduledAt, plannedDurationMinutes: info.durationMinutes }];
      });

      // Disruption and delay, against the published schedule.
      const projected = new Map(projection.items.map((item) => [item.id, item]));
      let totalShift = 0;
      let courtChanges = 0;
      let doNothingDelay = 0;
      let planDelay = 0;
      let planLastEnd = Number.NEGATIVE_INFINITY;
      const changedMatchIds: string[] = [];
      for (const assignment of assignments) {
        const info = snapshot.fixtures.get(assignment.matchId)!;
        if (assignment.scheduledAt !== null && assignment.plannedDurationMinutes !== null) {
          const end = Date.parse(reservations.running.get(assignment.matchId)?.end ?? new Date(Date.parse(assignment.scheduledAt) + assignment.plannedDurationMinutes * 60_000).toISOString());
          planLastEnd = Math.max(planLastEnd, end);
        }
        if (info.live || info.scheduledAt === null) continue;
        const published = Date.parse(info.scheduledAt);
        const doNothingStart = projected.get(assignment.matchId)?.projectedStart;
        if (doNothingStart) doNothingDelay += Math.max(0, (Date.parse(doNothingStart) - published) / 60_000);
        if (assignment.scheduledAt !== null) {
          const proposed = Date.parse(assignment.scheduledAt);
          planDelay += Math.max(0, (proposed - published) / 60_000);
          if (proposed !== published || assignment.courtId !== info.courtId) {
            changedMatchIds.push(assignment.matchId);
            totalShift += Math.abs(proposed - published) / 60_000;
            if (assignment.courtId !== info.courtId) courtChanges += 1;
          }
        }
      }
      for (const item of projection.items) if (item.state === 'COMPLETED' && item.actualEnd !== null) planLastEnd = Math.max(planLastEnd, Date.parse(item.actualEnd));
      const live = {
        strategy: input.strategy,
        stage,
        asOf,
        reason: input.reason ?? null,
        affectedMatchIds: [...affected].sort(),
        preservedMatchIds: built.preservedIds,
        changedMatchIds: changedMatchIds.sort(),
        changedCount: changedMatchIds.length,
        totalShiftMinutes: Math.round(totalShift),
        courtChanges,
        doNothing: { projectedLastEnd: projection.summary.projectedLastEnd, totalDelayMinutes: Math.round(doNothingDelay) },
        plan: { lastEnd: Number.isFinite(planLastEnd) ? new Date(planLastEnd).toISOString() : null, totalDelayMinutes: Math.round(planDelay) },
        delayReductionMinutes: Math.round(doNothingDelay - planDelay),
      };
      const draft: NewScheduleRun = { ...run, assignments, solver: `${run.solver}+live`, metrics: { ...run.metrics, live } };
      await hooks.afterSolve?.();

      const snapshotHash = planningInputHash(snapshot);
      const summary = await context.db.transaction(async (transaction) => {
        await lockTournamentSchedule(transaction, tournamentId);
        const current = await loadTournamentSchedule(transaction, tournamentId);
        if (current.scheduleRevision !== snapshot.scheduleRevision || planningInputHash(current) !== snapshotHash) {
          fail('STALE_REVISION', 'Data jadwal berubah saat rencana ulang sedang dibuat. Buat ulang.', { baseScheduleRevision: snapshot.scheduleRevision, actualScheduleRevision: current.scheduleRevision });
        }
        return persistRun(transaction, current, draft, actor, requestId);
      });
      return this.getRun(summary.id);
    },

    async listRuns(tournamentId: string) {
      const revision = await currentRevision(tournamentId);
      const rows = await context.db.select().from(scheduleRuns).where(eq(scheduleRuns.tournamentId, tournamentId)).orderBy(desc(scheduleRuns.createdAt), desc(scheduleRuns.id));
      return rows.map((row) => runSummary(row, revision));
    },

    async getRun(id: string) {
      const row = (await context.db.select().from(scheduleRuns).where(eq(scheduleRuns.id, id)).limit(1))[0];
      if (row === undefined) fail('NOT_FOUND', 'Rencana jadwal tidak ditemukan', { id });
      const assignments = await context.db.select().from(scheduleRunAssignments).where(eq(scheduleRunAssignments.runId, id)).orderBy(asc(scheduleRunAssignments.scheduledAt), asc(scheduleRunAssignments.matchId));
      return {
        ...runSummary(row, await currentRevision(row.tournamentId)),
        assignments: assignments.map((assignment) => ({
          matchId: assignment.matchId,
          courtId: assignment.courtId,
          scheduledAt: toIsoStringOrNull(assignment.scheduledAt),
          plannedDurationMinutes: assignment.plannedDurationMinutes,
          locked: assignment.locked,
        })),
      };
    },
  };
}

export type SchedulingService = ReturnType<typeof createSchedulingService>;
