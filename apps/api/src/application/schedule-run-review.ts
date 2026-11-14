import type { ApiErrorCode, ScheduleRunBlocker, ScheduleRunFinding, ScheduleRunFixtureClassification, ScheduleRunFixtureComparison } from '@tournament/contracts';
import { validateScheduleChange, type ScheduledItem, type ScheduleViolation } from '@tournament/scheduler';

import { LIVE_POLICY, withReservations, type LiveReservations } from './live-schedule.js';
import { OPEN_MATCH_STATUSES } from './team-tie.js';
import { describeViolation, fixtureLabel, newBookingDuration, planningInputHash, type TournamentSchedule } from './tournament-schedule.js';

/**
 * Reviewing a schedule run against the live schedule (Phase S4). Pure: it reads a
 * `TournamentSchedule` loaded by the caller and the run's stored rows, and decides
 *
 * - how each fixture fares (new, moved, unchanged, kept locked, unplaced, conflicted),
 * - whether the run is stale: its base revision or its planning-input hash no longer
 *   matches. The hash covers what the revision does not — results, walkovers and
 *   knockout advancement change fixtures and participants without moving it,
 * - which hard constraints the proposal breaks against the live state, re-validated
 *   from the current players, rosters, dependencies, courts, closures, sessions,
 *   durations, rest, buffer and locks (never trusted from the run),
 * - and so whether it may be applied now, and what an apply would answer if not.
 *
 * Preview, validate and apply all call this; apply calls it again under the schedule
 * lock and with the affected match rows locked, so its verdict is authoritative there.
 */

export interface RunRecord {
  readonly id: string;
  readonly status: 'DRAFT' | 'APPLIED' | 'DISCARDED';
  readonly baseScheduleRevision: number;
  readonly inputHash: string;
  readonly parameters: Record<string, unknown>;
  readonly metrics: Record<string, unknown>;
}

export interface RunAssignmentRecord {
  readonly matchId: string;
  readonly courtId: string | null;
  /** ISO instant. */
  readonly scheduledAt: string | null;
  readonly plannedDurationMinutes: number | null;
  readonly locked: boolean;
}

/** A booking the apply would write. */
export interface RunChange {
  readonly matchId: string;
  readonly courtId: string;
  readonly scheduledAt: string;
  readonly plannedDurationMinutes: number;
}

/** A blocker whose code is a known API error (what an apply answers with). */
export type RunBlocker = Omit<ScheduleRunBlocker, 'code'> & { readonly code: ApiErrorCode };

export interface RunEvaluation {
  readonly eligible: boolean;
  readonly stale: boolean;
  readonly currentScheduleRevision: number;
  /** Ordered: the first one is what an apply answers with. */
  readonly blockers: readonly RunBlocker[];
  readonly conflicts: readonly ScheduleRunFinding[];
  readonly warnings: readonly ScheduleRunFinding[];
  readonly needsConfirmation: boolean;
  readonly participantCoverage: 'COMPLETE' | 'PARTIAL';
  readonly unresolvedMatchIds: readonly string[];
  readonly lockedConflictMatchIds: readonly string[];
  readonly missingMatchIds: readonly string[];
  readonly fixtures: readonly ScheduleRunFixtureComparison[];
  readonly counts: Readonly<Record<ScheduleRunFixtureClassification, number>>;
  readonly changes: readonly RunChange[];
  readonly summary: string;
}

const OPEN = new Set<string>(OPEN_MATCH_STATUSES);

const BLOCKER_ORDER: readonly ScheduleRunBlocker['reason'][] = [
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
  'PAST_START',
  'HARD_CONFLICT',
];

/** One validator finding as a stored/served finding, with an Indonesian message. */
export function describeFinding(schedule: TournamentSchedule, proposal: readonly ScheduledItem[], changed: ReadonlySet<string>, violation: ScheduleViolation, severity: ScheduleRunFinding['severity']): ScheduleRunFinding & { readonly apiCode: ApiErrorCode } {
  const described = describeViolation(schedule, proposal, changed, violation);
  const playerIds = violation.participantIds?.filter((id) => !id.startsWith('team:'));
  return {
    severity,
    code: violation.code,
    message: described.message,
    matchIds: [...violation.itemIds],
    ...(violation.resourceId === undefined ? {} : { courtId: violation.resourceId }),
    ...(playerIds === undefined ? {} : { playerIds }),
    apiCode: described.code,
  };
}

export function withoutApiCode(described: ScheduleRunFinding & { readonly apiCode: ApiErrorCode }): ScheduleRunFinding {
  const { apiCode, ...finding } = described;
  void apiCode;
  return finding;
}

function sameInstant(left: string | null, right: string | null): boolean {
  if (left === null || right === null) return left === right;
  return Date.parse(left) === Date.parse(right);
}

function endOf(scheduledAt: string, minutes: number): string {
  return new Date(Date.parse(scheduledAt) + minutes * 60_000).toISOString();
}

function when(schedule: TournamentSchedule, iso: string | null): string {
  if (iso === null) return '-';
  return new Intl.DateTimeFormat('id-ID', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: schedule.timezone }).format(new Date(iso));
}

function where(schedule: TournamentSchedule, booking: { courtId: string | null; scheduledAt: string | null } | null): string {
  if (booking === null || booking.scheduledAt === null) return 'belum dijadwalkan';
  const court = booking.courtId === null ? 'tanpa lapangan' : schedule.courtNames.get(booking.courtId) ?? 'lapangan lain';
  return `${court}, ${when(schedule, booking.scheduledAt)}`;
}

/** The run's planned category scope; null: every category. */
function scopeOf(run: RunRecord): ReadonlySet<string> | null {
  const scope = run.parameters.scope as { categoryIds?: unknown } | undefined;
  return Array.isArray(scope?.categoryIds) ? new Set(scope.categoryIds.filter((id): id is string => typeof id === 'string')) : null;
}

/** The solver's stored reasons for fixtures it could not place, by match id. */
function storedReasons(run: RunRecord): ReadonlyMap<string, string> {
  const entries = Array.isArray(run.metrics.unscheduled) ? (run.metrics.unscheduled as Array<{ matchId?: unknown; reasons?: Array<{ message?: unknown }> }>) : [];
  return new Map(entries.flatMap((entry) => (typeof entry.matchId === 'string' ? [[entry.matchId, (entry.reasons ?? []).map((reason) => String(reason.message ?? '')).filter((text) => text !== '').join(' ')] as const] : [])));
}

/**
 * `live` (Phase S6): what is running now, at its real start and projected end, and who
 * finished recently. With it, the proposal is checked against actual court occupancy
 * and players still playing or resting, not only against the published plan; and a
 * live replan may not move a fixture to a time that has already passed.
 */
export function evaluateRun(schedule: TournamentSchedule, run: RunRecord, assignments: readonly RunAssignmentRecord[], live?: { readonly reservations: LiveReservations; readonly asOf: string }): RunEvaluation {
  const open = new Map(schedule.baseline.map((item) => [item.id, item]));
  const blockers: RunBlocker[] = [];
  const block = (code: ApiErrorCode, reason: ScheduleRunBlocker['reason'], message: string, matchIds: readonly string[] = []) => blockers.push({ code, reason, message, matchIds: [...matchIds] });

  if (run.status === 'APPLIED') block('SCHEDULE_RUN_APPLIED', 'RUN_APPLIED', 'Rencana jadwal ini sudah diterapkan.');
  if (run.status === 'DISCARDED') block('SCHEDULE_RUN_DISCARDED', 'RUN_DISCARDED', 'Rencana jadwal ini sudah dibuang dan tidak bisa diterapkan.');

  const unplaced = assignments.filter((assignment) => assignment.courtId === null || assignment.scheduledAt === null).map((assignment) => assignment.matchId);
  if (unplaced.length > 0 || run.metrics.status === 'PARTIAL') {
    block('SCHEDULE_RUN_PARTIAL', 'PARTIAL', `Rencana ini tidak lengkap: ${unplaced.length} pertandingan belum mendapat jadwal. Rencana sebagian tidak diterapkan; perbaiki sesi, lapangan atau durasi lalu buat ulang rencana.`, unplaced);
  }
  const revisionMoved = run.baseScheduleRevision !== schedule.scheduleRevision;
  const inputChanged = planningInputHash(schedule) !== run.inputHash;
  if (revisionMoved) {
    block('SCHEDULE_RUN_STALE', 'REVISION_MOVED', `Jadwal turnamen sudah berubah sejak rencana ini dibuat (revisi ${run.baseScheduleRevision} → ${schedule.scheduleRevision}). Buat ulang rencana jadwal.`);
  } else if (inputChanged) {
    block('SCHEDULE_RUN_STALE', 'INPUT_CHANGED', 'Data pertandingan berubah sejak rencana ini dibuat (hasil, status, atau peserta babak gugur). Buat ulang rencana jadwal.');
  }

  // Fixture by fixture: what exists now, what the run proposes, and what would be written.
  const changes: RunChange[] = [];
  const lockedConflicts: string[] = [];
  const pending: Array<{ assignment: RunAssignmentRecord; current: ScheduleRunFixtureComparison['current']; base: Omit<ScheduleRunFixtureComparison, 'classification' | 'explanation' | 'findingCodes'>; note: string | null; closed: boolean }> = [];
  const closed: string[] = [];
  const started: string[] = [];
  const durationChanged: string[] = [];
  for (const assignment of [...assignments].sort((left, right) => (schedule.fixtures.get(left.matchId)?.matchNumber ?? 0) - (schedule.fixtures.get(right.matchId)?.matchNumber ?? 0) || (left.matchId < right.matchId ? -1 : 1))) {
    const info = schedule.fixtures.get(assignment.matchId);
    const item = open.get(assignment.matchId);
    const proposed = assignment.courtId === null || assignment.scheduledAt === null ? null : { courtId: assignment.courtId, scheduledAt: assignment.scheduledAt, plannedDurationMinutes: assignment.plannedDurationMinutes };
    const current = item === undefined || item.interval === undefined || item.interval === null
      ? (item === undefined ? null : item.resourceId === undefined || item.resourceId === null ? null : { courtId: item.resourceId, scheduledAt: null, plannedDurationMinutes: null })
      : { courtId: item.resourceId ?? null, scheduledAt: new Date(Date.parse(item.interval.start)).toISOString(), plannedDurationMinutes: info?.durationMinutes ?? null };
    const base = {
      matchId: assignment.matchId,
      matchNumber: info?.matchNumber ?? null,
      categoryCode: info?.categoryCode ?? null,
      roundLabel: info?.roundLabel ?? null,
      status: info?.status ?? null,
      current,
      proposed,
      locked: item?.locked === true,
    };
    if (info === undefined || item === undefined || !OPEN.has(info.status)) {
      closed.push(assignment.matchId);
      pending.push({ assignment, current, base, note: info === undefined ? 'Pertandingan ini sudah tidak ada.' : `Pertandingan ini sudah berstatus ${info.status}; jadwalnya tidak lagi bisa diubah.`, closed: true });
      continue;
    }
    const same = proposed !== null && current !== null && current.courtId === proposed.courtId && sameInstant(current.scheduledAt, proposed.scheduledAt) && current.plannedDurationMinutes === proposed.plannedDurationMinutes;
    if (item.locked === true && proposed !== null && !same) {
      if (info.live) started.push(assignment.matchId);
      else lockedConflicts.push(assignment.matchId);
      pending.push({ assignment, current, base, note: info.live ? 'Pertandingan ini sudah dimulai, sehingga jadwalnya tidak bisa diubah lagi.' : 'Jadwal pertandingan ini dikunci setelah rencana dibuat dan berbeda dari rencana.', closed: false });
      continue;
    }
    if (proposed !== null && !same && item.locked !== true) {
      const expected = newBookingDuration(schedule, assignment.matchId);
      if (proposed.plannedDurationMinutes !== expected) durationChanged.push(assignment.matchId);
      changes.push({ matchId: assignment.matchId, courtId: proposed.courtId, scheduledAt: new Date(Date.parse(proposed.scheduledAt)).toISOString(), plannedDurationMinutes: proposed.plannedDurationMinutes ?? expected });
    }
    pending.push({ assignment, current, base, note: null, closed: false });
  }
  if (closed.length > 0) block('SCHEDULE_RUN_STALE', 'FIXTURE_CLOSED', `${closed.length} pertandingan dalam rencana sudah selesai, dibatalkan, atau tidak ada lagi. Buat ulang rencana jadwal.`, closed);
  if (started.length > 0) block('SCHEDULE_RUN_STALE', 'FIXTURE_STARTED', `${started.length} pertandingan dalam rencana sudah dimulai. Buat ulang rencana jadwal.`, started);

  // Every open fixture the run was meant to plan must be in it (live ones without a booking excepted).
  const scope = scopeOf(run);
  const planned = new Set(assignments.map((assignment) => assignment.matchId));
  const missing = schedule.baseline
    .filter((item) => !planned.has(item.id))
    .filter((item) => {
      const info = schedule.fixtures.get(item.id);
      if (info === undefined || (scope !== null && !scope.has(info.categoryId))) return false;
      return !(info.live && (item.interval === undefined || item.interval === null));
    })
    .map((item) => item.id)
    .sort();
  if (missing.length > 0) block('SCHEDULE_RUN_STALE', 'MISSING_ASSIGNMENT', `${missing.length} pertandingan yang seharusnya direncanakan tidak ada dalam rencana ini (misalnya pertandingan baru dari bagan). Buat ulang rencana jadwal.`, missing);
  if (lockedConflicts.length > 0) block('SCHEDULE_LOCKED', 'LOCK_CONFLICT', `${lockedConflicts.length} pertandingan sudah dikunci dengan jadwal yang berbeda dari rencana. Buka kuncinya atau buat ulang rencana.`, lockedConflicts);
  if (durationChanged.length > 0) block('SCHEDULE_RUN_STALE', 'DURATION_CHANGED', 'Perkiraan durasi pertandingan berubah sejak rencana dibuat. Buat ulang rencana jadwal.', durationChanged);
  if (live !== undefined && run.parameters.mode === 'LIVE') {
    const cutoff = Date.parse(live.asOf) - LIVE_POLICY.delayGraceMinutes * 60_000;
    const past = changes.filter((change) => Date.parse(change.scheduledAt) < cutoff).map((change) => change.matchId);
    if (past.length > 0) block('SCHEDULE_RUN_STALE', 'PAST_START', `${past.length} jadwal baru dalam rencana ini sudah lewat waktunya. Buat ulang rencana dari kondisi terkini.`, past);
  }

  // Hard constraints of the whole proposal against the live state, rebuilt from scratch.
  const byId = new Map(changes.map((change) => [change.matchId, change]));
  const base = live === undefined ? schedule.baseline : withReservations(schedule.baseline, live.reservations);
  const proposal: ScheduledItem[] = base.map((item) => {
    const change = byId.get(item.id);
    return change === undefined ? item : { ...item, resourceId: change.courtId, interval: { start: change.scheduledAt, end: endOf(change.scheduledAt, change.plannedDurationMinutes) } };
  });
  const changed = new Set(byId.keys());
  const result = validateScheduleChange({ baseline: base, items: proposal, resources: schedule.resources, dependencies: schedule.dependencies, constraints: schedule.constraints });
  const conflicts = result.violations.map((violation) => describeFinding(schedule, proposal, changed, violation, 'ERROR'));
  const warnings = result.warnings.map((violation) => describeFinding(schedule, proposal, changed, violation, 'WARNING'));
  if (conflicts.length > 0) {
    const first = conflicts[0]!;
    const subject = first.matchIds.find((id) => changed.has(id)) ?? first.matchIds[0];
    block(first.apiCode, 'HARD_CONFLICT', `Rencana bentrok dengan jadwal saat ini (${conflicts.length} temuan). Pertandingan ${subject === undefined ? '' : fixtureLabel(schedule, subject)}: ${first.message}`, [...new Set(conflicts.flatMap((conflict) => conflict.matchIds))].sort());
  }
  blockers.sort((left, right) => BLOCKER_ORDER.indexOf(left.reason) - BLOCKER_ORDER.indexOf(right.reason));

  const findingCodes = new Map<string, string[]>();
  for (const finding of [...conflicts, ...warnings]) {
    for (const id of finding.matchIds) findingCodes.set(id, [...new Set([...(findingCodes.get(id) ?? []), finding.code])]);
  }
  const conflictIds = new Set(conflicts.flatMap((conflict) => conflict.matchIds));
  const reasons = storedReasons(run);
  const counts: Record<ScheduleRunFixtureClassification, number> = { NEWLY_SCHEDULED: 0, RESCHEDULED: 0, UNCHANGED: 0, PRESERVED_LOCKED: 0, UNSCHEDULED: 0, CONFLICTED: 0 };
  const fixtures = pending.map(({ assignment, current, base, note, closed: isClosed }): ScheduleRunFixtureComparison => {
    let classification: ScheduleRunFixtureClassification;
    let explanation: string;
    const proposed = base.proposed;
    if (isClosed || note !== null) {
      classification = 'CONFLICTED';
      explanation = note ?? 'Bentrok dengan jadwal saat ini.';
    } else if (proposed === null) {
      classification = 'UNSCHEDULED';
      explanation = `Tidak mendapat jadwal dalam rencana ini.${reasons.get(assignment.matchId) ? ` ${reasons.get(assignment.matchId)}` : ''}`;
    } else if (conflictIds.has(assignment.matchId) && changed.has(assignment.matchId)) {
      classification = 'CONFLICTED';
      explanation = conflicts.find((conflict) => conflict.matchIds.includes(assignment.matchId))?.message ?? 'Bentrok dengan jadwal saat ini.';
    } else if (base.locked) {
      classification = 'PRESERVED_LOCKED';
      explanation = `Jadwal dikunci atau sedang berlangsung; dipertahankan: ${where(schedule, current)}.`;
    } else if (!changed.has(assignment.matchId)) {
      classification = 'UNCHANGED';
      explanation = `Tidak berubah: ${where(schedule, current)}.`;
    } else if (current === null || current.scheduledAt === null) {
      classification = 'NEWLY_SCHEDULED';
      explanation = `Dijadwalkan: ${where(schedule, proposed)} (${proposed.plannedDurationMinutes ?? '-'} menit).`;
    } else {
      classification = 'RESCHEDULED';
      explanation = `Dipindah dari ${where(schedule, current)} ke ${where(schedule, proposed)} (${proposed.plannedDurationMinutes ?? '-'} menit).`;
    }
    counts[classification] += 1;
    return { ...base, classification, explanation, findingCodes: findingCodes.get(assignment.matchId) ?? [] };
  });

  const eligible = blockers.length === 0;
  const summary = eligible
    ? `Rencana ini bisa diterapkan: ${counts.NEWLY_SCHEDULED} pertandingan dijadwalkan baru, ${counts.RESCHEDULED} dipindah, ${counts.UNCHANGED} tetap, ${counts.PRESERVED_LOCKED} dikunci.${warnings.length > 0 ? ` Ada ${warnings.length} kemungkinan bentrok peserta babak gugur yang belum diketahui; konfirmasi diperlukan saat menerapkan.` : ''}`
    : `Rencana ini tidak bisa diterapkan: ${blockers[0]!.message}`;

  return {
    eligible,
    stale: revisionMoved || inputChanged,
    currentScheduleRevision: schedule.scheduleRevision,
    blockers,
    conflicts: conflicts.map(withoutApiCode),
    warnings: warnings.map(withoutApiCode),
    needsConfirmation: warnings.length > 0,
    participantCoverage: result.participantCoverage,
    unresolvedMatchIds: result.unresolvedItemIds,
    lockedConflictMatchIds: lockedConflicts.sort(),
    missingMatchIds: missing,
    fixtures,
    counts,
    changes,
    summary,
  };
}
