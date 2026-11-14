import type { ApiErrorCode } from '@tournament/contracts';
import {
  bracketSlots,
  courts,
  courtUnavailability,
  lockAdvisoryKey,
  matches,
  players,
  teamMembers,
  teamRosterMembers,
  tournamentCategories,
  tournamentSessions,
  tournaments,
  type Transaction,
} from '@tournament/database';
import {
  parseInstant,
  validateScheduleChange,
  type ScheduledItem,
  type ScheduleValidationResult,
  type ScheduleViolation,
  type SchedulingConstraints,
  type SchedulingDependency,
  type SchedulingResource,
  type SolverInput,
  type SolverItem,
  type TimeInterval,
  type UnscheduledReason,
} from '@tournament/scheduler';
import { and, asc, count, eq, inArray, ne, sql } from 'drizzle-orm';

import { hashValue, stableJson, toIsoString } from './context.js';
import { ApplicationError, fail } from './errors.js';
import { OPEN_MATCH_STATUSES } from './team-tie.js';

/**
 * The Tournament Management adapter for `@tournament/scheduler` (Phases S1–S3).
 *
 * It maps the tournament's own records onto the scheduler's generic model, inside the
 * caller's transaction, and turns the scheduler's typed violations back into the API's
 * Indonesian errors. It owns no data: players, teams, brackets, courts, sessions and
 * closures are read from their tables every time.
 *
 * Mapping:
 * - item          = an open (SCHEDULED/READY/IN_PROGRESS) fixture: a SINGLE match or a
 *                   TIE. RUBBERs are never items — they play inside their tie's booking.
 * - duration      = per match: the category's `matchDurationMinutes`, else the
 *                   tournament's; a TIE takes that once per rubber (played in turn on its
 *                   court); a RELAY match takes it once. A booking keeps the duration
 *                   captured when it was written (`matches.planned_duration_minutes`);
 *                   bookings written before Phase S2 have none and use the current
 *                   estimate — documented legacy fallback.
 * - interval      = `[scheduledAt, scheduledAt + duration)`.
 * - participants  = the actual players: `team_members` (singles/doubles) and
 *                   `team_roster_members` (a TEAM squad's whole roster). A team with no
 *                   recorded players falls back to one participant for the team itself.
 * - unresolved    = a fixture with a side still to be decided (a knockout slot).
 * - dependencies  = knockout wiring, while the feeders are open; they carry participants,
 *                   so the tournament's rest applies to the gap.
 * - resources     = the tournament's courts (deleted ones are absent); a court marked
 *                   UNAVAILABLE is unavailable; `court_unavailability` rows are its
 *                   unavailable intervals.
 * - constraints   = `tournaments.min_rest_minutes` (rest), `schedule_buffer_minutes`
 *                   (court changeover) and, when the tournament has any sessions, the
 *                   sessions as planning windows. No sessions: no window constraint.
 * - locked        = IN_PROGRESS, or schedule-locked by an organiser.
 *
 * For the solver (Phase S3, `buildTournamentSolverInput`) the same mapping is used, plus:
 * - in scope       = open fixtures of the chosen categories (all, by default). Open
 *                    fixtures outside the scope keep their bookings as fixed items, so
 *                    their courts and players stay taken; unbooked ones are left out.
 * - fixed          = locked fixtures with a booking (and, with `keepExistingBookings`,
 *                    every booked one) keep it exactly, at its captured duration.
 * - new placements = today's duration estimate (`newBookingDuration`), on the chosen
 *                    courts (all live, available ones by default), at or after the
 *                    planning start, inside the sessions (or the horizon without them).
 * - sequence       = round number, then match number: earlier rounds are placed first.
 * - TEAM ties and RELAY matches are single items: a tie books one court for all its
 *   rubbers (its whole roster takes part), a relay match one court for one match length.
 *   Rubbers are never items.
 */

export type MatchRow = typeof matches.$inferSelect;

/** The one lock every scheduling write takes, first, before any row lock. */
export async function lockTournamentSchedule(transaction: Transaction, tournamentId: string): Promise<void> {
  await lockAdvisoryKey(transaction, `schedule:${tournamentId}`);
}

/**
 * Increments the tournament's schedule revision, in the caller's transaction. Every
 * change to an organiser-controlled scheduling input calls it (bookings, locks, sessions,
 * court availability, durations, rest, buffer, regenerated fixtures). Score recording
 * does not, by design — see `docs/development/current-status.md`.
 */
export async function bumpScheduleRevision(transaction: Transaction, tournamentId: string): Promise<number> {
  const rows = await transaction.update(tournaments).set({ scheduleRevision: sql`${tournaments.scheduleRevision} + 1` }).where(eq(tournaments.id, tournamentId)).returning({ scheduleRevision: tournaments.scheduleRevision });
  const row = rows[0];
  if (row === undefined) fail('NOT_FOUND', 'Turnamen tidak ditemukan');
  return row.scheduleRevision;
}

/** Reads the revision under the schedule lock and refuses a stale `expected`. */
export async function assertScheduleRevision(transaction: Transaction, tournamentId: string, expected: number | undefined): Promise<number> {
  const row = (await transaction.select({ scheduleRevision: tournaments.scheduleRevision }).from(tournaments).where(eq(tournaments.id, tournamentId)).limit(1))[0];
  if (row === undefined) fail('NOT_FOUND', 'Turnamen tidak ditemukan');
  if (expected !== undefined && expected !== row.scheduleRevision) {
    fail('STALE_REVISION', 'Jadwal turnamen sudah diubah dari tempat lain. Muat ulang lalu coba lagi.', { expectedScheduleRevision: expected, actualScheduleRevision: row.scheduleRevision });
  }
  return row.scheduleRevision;
}

export interface ScheduleAssignment {
  readonly matchId: string;
  readonly courtId: string | null;
  readonly scheduledAt: string | null;
}

export interface FixtureInfo {
  readonly matchNumber: number;
  readonly categoryId: string;
  readonly roundNumber: number;
  readonly status: MatchRow['status'];
  readonly categoryCode: string;
  readonly roundLabel: string;
  readonly kind: MatchRow['kind'];
  readonly rubbers: number;
  /** The current booking's length: its snapshot, or the current estimate if it has none. */
  readonly durationMinutes: number;
  /** What a booking written now would capture. */
  readonly newBookingDurationMinutes: number;
  readonly teamIds: readonly string[];
  readonly live: boolean;
  readonly scheduleLocked: boolean;
  /** Phase S6: the booking and what actually happened, for every fixture (not only open ones). */
  readonly courtId: string | null;
  readonly scheduledAt: string | null;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly participantIds: readonly string[];
}

export interface SessionWindow {
  readonly id: string;
  readonly label: string;
  readonly startsAt: string;
  readonly endsAt: string;
}

export interface UnavailableWindow {
  readonly id: string;
  readonly courtId: string;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly reason: string;
}

export interface TournamentSchedule {
  readonly tournamentId: string;
  readonly timezone: string;
  readonly scheduleRevision: number;
  readonly matchDurationMinutes: number;
  readonly minRestMinutes: number;
  readonly bufferMinutes: number;
  readonly baseline: readonly ScheduledItem[];
  readonly resources: readonly SchedulingResource[];
  readonly dependencies: readonly SchedulingDependency[];
  readonly constraints: SchedulingConstraints;
  readonly sessions: readonly SessionWindow[];
  readonly unavailability: readonly UnavailableWindow[];
  readonly fixtures: ReadonlyMap<string, FixtureInfo>;
  readonly courtNames: ReadonlyMap<string, string>;
  readonly playerNames: ReadonlyMap<string, string>;
}

const OPEN = new Set<string>(OPEN_MATCH_STATUSES);

function interval(scheduledAt: string | null, durationMinutes: number): TimeInterval | null {
  if (scheduledAt === null) return null;
  const start = parseInstant(scheduledAt);
  // An unreadable time is passed through as-is so the validator reports it.
  if (start === null) return { start: scheduledAt, end: scheduledAt };
  return { start: new Date(start).toISOString(), end: new Date(start + durationMinutes * 60_000).toISOString() };
}

/** Reads the whole tournament's current schedule. Call it after `lockTournamentSchedule`. */
export async function loadTournamentSchedule(transaction: Transaction, tournamentId: string): Promise<TournamentSchedule> {
  const tournament = (await transaction.select({
    duration: tournaments.matchDurationMinutes,
    timezone: tournaments.timezone,
    minRest: tournaments.minRestMinutes,
    buffer: tournaments.scheduleBufferMinutes,
    revision: tournaments.scheduleRevision,
  }).from(tournaments).where(eq(tournaments.id, tournamentId)).limit(1))[0];
  if (tournament === undefined) fail('NOT_FOUND', 'Turnamen tidak ditemukan');

  const categories = await transaction.select({ id: tournamentCategories.id, code: tournamentCategories.code, duration: tournamentCategories.matchDurationMinutes }).from(tournamentCategories).where(eq(tournamentCategories.tournamentId, tournamentId));
  const categoryIds = categories.map((category) => category.id);
  const categoryById = new Map(categories.map((category) => [category.id, category]));

  const [fixtureRows, rubberCounts, courtRows, memberRows, rosterRows, slotRows, sessionRows, closureRows] = await Promise.all([
    transaction.select().from(matches).where(and(eq(matches.tournamentId, tournamentId), ne(matches.kind, 'RUBBER'))),
    transaction.select({ tieId: matches.parentMatchId, rubbers: count() }).from(matches).where(and(eq(matches.tournamentId, tournamentId), eq(matches.kind, 'RUBBER'))).groupBy(matches.parentMatchId),
    transaction.select({ id: courts.id, name: courts.name, status: courts.status, deletedAt: courts.deletedAt }).from(courts).where(eq(courts.tournamentId, tournamentId)),
    categoryIds.length === 0 ? [] : transaction.select({ teamId: teamMembers.teamId, playerId: teamMembers.playerId, name: players.fullName }).from(teamMembers).innerJoin(players, eq(players.id, teamMembers.playerId)).where(inArray(teamMembers.categoryId, categoryIds)),
    categoryIds.length === 0 ? [] : transaction.select({ teamId: teamRosterMembers.teamId, playerId: teamRosterMembers.playerId, name: players.fullName }).from(teamRosterMembers).innerJoin(players, eq(players.id, teamRosterMembers.playerId)).where(inArray(teamRosterMembers.categoryId, categoryIds)),
    categoryIds.length === 0 ? [] : transaction.select({ id: bracketSlots.id, roundId: bracketSlots.roundId, slotIndex: bracketSlots.slotIndex, feedsIntoSlotId: bracketSlots.feedsIntoSlotId }).from(bracketSlots).where(inArray(bracketSlots.categoryId, categoryIds)),
    transaction.select().from(tournamentSessions).where(eq(tournamentSessions.tournamentId, tournamentId)).orderBy(asc(tournamentSessions.startsAt), asc(tournamentSessions.id)),
    transaction.select().from(courtUnavailability).where(eq(courtUnavailability.tournamentId, tournamentId)).orderBy(asc(courtUnavailability.startsAt), asc(courtUnavailability.id)),
  ]);

  const playersByTeam = new Map<string, string[]>();
  const playerNames = new Map<string, string>();
  for (const row of [...memberRows, ...rosterRows]) {
    playersByTeam.set(row.teamId, [...(playersByTeam.get(row.teamId) ?? []), row.playerId]);
    playerNames.set(row.playerId, row.name);
  }
  // Sorted: rows come back in no guaranteed order, and the planning-input hash must not depend on it.
  const participantsOf = (teamId: string) => [...(playersByTeam.get(teamId) ?? [`team:${teamId}`])].sort();
  const rubbersByTie = new Map(rubberCounts.flatMap((row) => (row.tieId === null ? [] : [[row.tieId, Number(row.rubbers)] as const])));

  const fixtures = new Map<string, FixtureInfo>();
  const baseline: ScheduledItem[] = [];
  for (const row of fixtureRows) {
    const rubbers = row.kind === 'TIE' ? Math.max(1, rubbersByTie.get(row.id) ?? 0) : 1;
    const perMatch = categoryById.get(row.categoryId)?.duration ?? tournament.duration;
    const teamIds = [row.homeTeamId, row.awayTeamId].filter((teamId): teamId is string => teamId !== null);
    const info: FixtureInfo = {
      matchNumber: row.matchNumber,
      categoryId: row.categoryId,
      roundNumber: row.roundNumber,
      status: row.status,
      categoryCode: categoryById.get(row.categoryId)?.code ?? '?',
      roundLabel: row.roundLabel,
      kind: row.kind,
      rubbers,
      durationMinutes: row.plannedDurationMinutes ?? perMatch * rubbers,
      newBookingDurationMinutes: perMatch * rubbers,
      teamIds,
      live: row.status === 'IN_PROGRESS',
      scheduleLocked: row.scheduleLockedAt !== null,
      courtId: row.courtId,
      scheduledAt: row.scheduledAt === null ? null : toIsoString(row.scheduledAt),
      startedAt: row.startedAt === null ? null : toIsoString(row.startedAt),
      completedAt: row.completedAt === null ? null : toIsoString(row.completedAt),
      participantIds: teamIds.flatMap(participantsOf),
    };
    fixtures.set(row.id, info);
    if (!OPEN.has(row.status)) continue;
    baseline.push({
      id: row.id,
      resourceId: row.courtId,
      interval: interval(row.scheduledAt === null ? null : toIsoString(row.scheduledAt), info.durationMinutes),
      participantIds: teamIds.flatMap(participantsOf),
      hasUnresolvedParticipants: teamIds.length < 2,
      locked: info.live || info.scheduleLocked,
    });
  }

  // Knockout wiring. A match occupies two adjacent slots (its own slot and the next);
  // the winner of every match whose slot feeds into either of them plays in it.
  const open = new Set(baseline.map((item) => item.id));
  const slotById = new Map(slotRows.map((slot) => [slot.id, slot]));
  const feeders = new Map<string, string[]>();
  for (const row of fixtureRows) {
    const target = row.bracketSlotId === null ? undefined : slotById.get(row.bracketSlotId)?.feedsIntoSlotId;
    if (target !== undefined && target !== null) feeders.set(target, [...(feeders.get(target) ?? []), row.id]);
  }
  const slotAt = new Map(slotRows.map((slot) => [`${slot.roundId}:${slot.slotIndex}`, slot.id]));
  const dependencies: SchedulingDependency[] = [];
  for (const row of fixtureRows) {
    if (!open.has(row.id) || row.bracketSlotId === null) continue;
    const own = slotById.get(row.bracketSlotId);
    if (own === undefined) continue;
    const pair = slotAt.get(`${own.roundId}:${own.slotIndex + 1}`);
    for (const slotId of [own.id, ...(pair === undefined ? [] : [pair])]) {
      for (const feederId of feeders.get(slotId) ?? []) {
        if (open.has(feederId)) dependencies.push({ predecessorId: feederId, successorId: row.id, carriesParticipants: true });
      }
    }
  }

  const sessions = sessionRows.map((row) => ({ id: row.id, label: row.label, startsAt: toIsoString(row.startsAt), endsAt: toIsoString(row.endsAt) }));
  const unavailability = closureRows.map((row) => ({ id: row.id, courtId: row.courtId, startsAt: toIsoString(row.startsAt), endsAt: toIsoString(row.endsAt), reason: row.reason }));
  const live = courtRows.filter((court) => court.deletedAt === null);
  return {
    tournamentId,
    timezone: tournament.timezone,
    scheduleRevision: tournament.revision,
    matchDurationMinutes: tournament.duration,
    minRestMinutes: tournament.minRest,
    bufferMinutes: tournament.buffer,
    baseline,
    resources: live.map((court) => ({
      id: court.id,
      available: court.status !== 'UNAVAILABLE',
      unavailableIntervals: unavailability.filter((window) => window.courtId === court.id).map((window) => ({ start: window.startsAt, end: window.endsAt })),
    })),
    dependencies,
    constraints: {
      minimumRestMinutes: tournament.minRest,
      resourceChangeoverMinutes: tournament.buffer,
      ...(sessions.length === 0 ? {} : { planningWindows: sessions.map((session) => ({ start: session.startsAt, end: session.endsAt })) }),
    },
    sessions,
    unavailability,
    fixtures,
    courtNames: new Map(live.map((court) => [court.id, court.name])),
    playerNames,
  };
}

/** The duration a booking of this fixture written now captures. */
export function newBookingDuration(schedule: TournamentSchedule, matchId: string): number {
  return schedule.fixtures.get(matchId)?.newBookingDurationMinutes ?? schedule.matchDurationMinutes;
}

/** The proposal: the baseline with these fixtures booked anew (capturing today's duration). */
function propose(schedule: TournamentSchedule, assignments: readonly ScheduleAssignment[]): ScheduledItem[] {
  const changes = new Map(assignments.map((assignment) => [assignment.matchId, assignment]));
  for (const matchId of changes.keys()) {
    if (!schedule.baseline.some((item) => item.id === matchId)) fail('INTERNAL_ERROR', 'Pertandingan yang dijadwalkan tidak ada di jadwal turnamen', { matchId });
  }
  return schedule.baseline.map((item) => {
    const change = changes.get(item.id);
    if (change === undefined) return item;
    return { ...item, resourceId: change.courtId, interval: interval(change.scheduledAt, newBookingDuration(schedule, item.id)) };
  });
}

export function validateTournamentScheduleChange(schedule: TournamentSchedule, assignments: readonly ScheduleAssignment[]): ScheduleValidationResult {
  return validateScheduleChange({
    baseline: schedule.baseline,
    items: propose(schedule, assignments),
    resources: schedule.resources,
    dependencies: schedule.dependencies,
    constraints: schedule.constraints,
  });
}

/**
 * A stable fingerprint of everything a planner would read: the same tournament state
 * always hashes the same, so a schedule run can be shown to have been planned from it.
 */
export function planningInputHash(schedule: TournamentSchedule): string {
  return hashValue(stableJson({
    revision: schedule.scheduleRevision,
    baseline: [...schedule.baseline].sort((left, right) => (left.id < right.id ? -1 : 1)).map((item) => ({ ...item, participantIds: [...(item.participantIds ?? [])].sort() })),
    resources: [...schedule.resources].sort((left, right) => (left.id < right.id ? -1 : 1)),
    dependencies: [...schedule.dependencies].sort((left, right) => `${left.predecessorId}:${left.successorId}` < `${right.predecessorId}:${right.successorId}` ? -1 : 1),
    constraints: schedule.constraints,
    durations: [...schedule.fixtures].map(([id, info]) => [id, info.newBookingDurationMinutes]).sort(),
  }));
}

/** An open booking, for reports. */
export interface BookingReference {
  readonly matchId: string;
  readonly matchNumber: number;
  readonly categoryCode: string;
  readonly courtId: string | null;
  readonly scheduledAt: string;
  readonly plannedEndAt: string;
}

function bookings(schedule: TournamentSchedule): BookingReference[] {
  return schedule.baseline.flatMap((item) => {
    const info = schedule.fixtures.get(item.id);
    if (info === undefined || item.interval === undefined || item.interval === null) return [];
    return [{ matchId: item.id, matchNumber: info.matchNumber, categoryCode: info.categoryCode, courtId: item.resourceId ?? null, scheduledAt: item.interval.start, plannedEndAt: item.interval.end }];
  });
}

const overlapsWindow = (booking: BookingReference, startsAt: string, endsAt: string) =>
  Date.parse(booking.scheduledAt) < Date.parse(endsAt) && Date.parse(startsAt) < Date.parse(booking.plannedEndAt);

/** Open bookings on a court during one of its closures. */
export function bookingsDuring(schedule: TournamentSchedule, window: { courtId: string; startsAt: string; endsAt: string }): BookingReference[] {
  return bookings(schedule).filter((booking) => booking.courtId === window.courtId && overlapsWindow(booking, window.startsAt, window.endsAt));
}

/** Open bookings not inside any session; none when the tournament has no sessions. */
export function bookingsOutsideSessions(schedule: TournamentSchedule): BookingReference[] {
  if (schedule.sessions.length === 0) return [];
  return bookings(schedule).filter((booking) => !schedule.sessions.some((session) =>
    Date.parse(session.startsAt) <= Date.parse(booking.scheduledAt) && Date.parse(booking.plannedEndAt) <= Date.parse(session.endsAt)));
}

// ---------------------------------------------------------------------------
// Violations → Indonesian API errors
// ---------------------------------------------------------------------------

function clock(iso: string, timezone: string): string {
  return new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: timezone }).format(new Date(iso));
}

function stamp(iso: string, timezone: string): string {
  return new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: timezone }).format(new Date(iso));
}

function names(schedule: TournamentSchedule, playerIds: readonly string[]): string {
  const known = playerIds.map((id) => schedule.playerNames.get(id)).filter((name): name is string => name !== undefined);
  if (known.length === 0) return 'Pemain';
  const shown = known.slice(0, 3).join(', ');
  return `Pemain ${shown}${known.length > 3 ? ` dan ${known.length - 3} lainnya` : ''}`;
}

export interface DescribedViolation {
  readonly code: ApiErrorCode;
  readonly message: string;
  readonly violation: ScheduleViolation;
}

/** One violation, from the point of view of the fixture being (re)scheduled. */
export function describeViolation(schedule: TournamentSchedule, proposal: readonly ScheduledItem[], changed: ReadonlySet<string>, violation: ScheduleViolation): DescribedViolation {
  const itemOf = (id: string | undefined) => proposal.find((item) => item.id === id);
  const label = (id: string | undefined) => {
    const info = id === undefined ? undefined : schedule.fixtures.get(id);
    return info === undefined ? 'lain' : `#${info.matchNumber} (${info.categoryCode})`;
  };
  const range = (id: string | undefined) => {
    const span = itemOf(id)?.interval;
    return span === undefined || span === null ? '-' : `${clock(span.start, schedule.timezone)}–${clock(span.end, schedule.timezone)}`;
  };
  const subject = violation.itemIds.find((id) => changed.has(id)) ?? violation.itemIds[0];
  // A pair where both sides moved (an auto-schedule plan): the other is the second one.
  const other = violation.itemIds.find((id) => id !== subject);
  const court = violation.resourceId === undefined ? 'Lapangan' : schedule.courtNames.get(violation.resourceId) ?? 'Lapangan';
  const result = (code: ApiErrorCode, message: string): DescribedViolation => ({ code, message, violation });

  switch (violation.code) {
    case 'LOCKED_ITEM_CHANGED':
      return schedule.fixtures.get(subject ?? '')?.live === true
        ? result('INVALID_MATCH_TRANSITION', 'Jadwal dan lapangan pertandingan yang sedang berlangsung tidak bisa diubah.')
        : result('SCHEDULE_LOCKED', `Jadwal pertandingan ${label(subject)} dikunci. Buka kuncinya dulu sebelum mengubah jadwal atau lapangannya.`);
    case 'UNKNOWN_RESOURCE':
      return result('NOT_FOUND', 'Lapangan tidak ditemukan di turnamen ini.');
    case 'RESOURCE_UNAVAILABLE':
      return result('COURT_UNAVAILABLE', `${court} sedang ditutup (tidak tersedia). Pilih lapangan lain, atau ubah statusnya di halaman Lapangan.`);
    case 'RESOURCE_UNAVAILABLE_WINDOW': {
      const [startsAt, endsAt] = (violation.value ?? '/').split('/');
      const window = schedule.unavailability.find((candidate) => candidate.courtId === violation.resourceId && Date.parse(candidate.startsAt) === Date.parse(startsAt ?? '') && Date.parse(candidate.endsAt) === Date.parse(endsAt ?? ''));
      const when = startsAt === undefined || endsAt === undefined || startsAt === '' ? '' : ` pada ${stamp(startsAt, schedule.timezone)}–${clock(endsAt, schedule.timezone)}`;
      return result('COURT_UNAVAILABLE', `${court} tidak bisa dipakai${when}${window === undefined ? '' : ` (${window.reason})`}. Pilih jam atau lapangan lain.`);
    }
    case 'OUTSIDE_PLANNING_WINDOW': {
      const list = schedule.sessions.slice(0, 3).map((session) => `${session.label} ${stamp(session.startsAt, schedule.timezone)}–${clock(session.endsAt, schedule.timezone)}`).join('; ');
      return result('SCHEDULE_CONFLICT', `Pertandingan ${label(subject)} pukul ${range(subject)} berada di luar sesi turnamen. Pilih jam di dalam salah satu sesi: ${list}${schedule.sessions.length > 3 ? '; …' : ''}.`);
    }
    case 'RESOURCE_OVERLAP': {
      const info = other === undefined ? undefined : schedule.fixtures.get(other);
      const length = info !== undefined && info.kind === 'TIE'
        ? `Pertandingan beregu itu diperkirakan ${info.durationMinutes} menit (${info.rubbers} partai berurutan).`
        : `Pertandingan itu diperkirakan ${info?.durationMinutes ?? schedule.matchDurationMinutes} menit.`;
      return result('COURT_OCCUPIED', `${court} sudah dipakai pertandingan ${label(other)} pukul ${range(other)}. ${length}`);
    }
    case 'RESOURCE_CHANGEOVER':
      return result('COURT_OCCUPIED', `${court} butuh jeda ${violation.requiredGapMinutes ?? 0} menit antarpertandingan; pertandingan ${label(other)} pukul ${range(other)} terlalu dekat.`);
    case 'PARTICIPANT_OVERLAP': {
      const subjectTeams = schedule.fixtures.get(subject ?? '')?.teamIds ?? [];
      const sharesTeam = (schedule.fixtures.get(other ?? '')?.teamIds ?? []).some((teamId) => subjectTeams.includes(teamId));
      return sharesTeam
        ? result('TEAM_ALREADY_PLAYING', `Salah satu tim sudah dijadwalkan di pertandingan ${label(other)} pukul ${range(other)}.`)
        : result('TEAM_ALREADY_PLAYING', `${names(schedule, violation.participantIds ?? [])} sudah dijadwalkan di pertandingan ${label(other)} pukul ${range(other)}. Satu pemain tidak bisa bermain di dua pertandingan sekaligus.`);
    }
    case 'PARTICIPANT_REST':
      return result('SCHEDULE_CONFLICT', `${names(schedule, violation.participantIds ?? [])} butuh istirahat minimal ${violation.requiredGapMinutes ?? 0} menit; pertandingan ${label(other)} pukul ${range(other)} terlalu dekat.`);
    case 'DEPENDENCY_NOT_SCHEDULED':
      return changed.has(violation.successorId ?? '')
        ? result('SCHEDULE_CONFLICT', `Pertandingan ${label(violation.successorId)} baru bisa diberi jam setelah pertandingan ${label(violation.predecessorId)} yang menentukan pesertanya dijadwalkan.`)
        : result('SCHEDULE_CONFLICT', `Jam pertandingan ${label(violation.predecessorId)} tidak bisa dikosongkan: pertandingan ${label(violation.successorId)} yang menunggu pemenangnya sudah dijadwalkan.`);
    case 'DEPENDENCY_ORDER': {
      const before = itemOf(violation.predecessorId)?.interval;
      const earliest = before === undefined || before === null ? '' : `, paling cepat pukul ${clock(new Date(Date.parse(before.end) + (violation.requiredGapMinutes ?? 0) * 60_000).toISOString(), schedule.timezone)}`;
      return result('SCHEDULE_CONFLICT', `Pertandingan ${label(violation.successorId)} harus dimulai setelah pertandingan ${label(violation.predecessorId)} yang menentukan pesertanya selesai${earliest}.`);
    }
    case 'INVALID_TIMESTAMP':
    case 'NON_POSITIVE_DURATION':
    case 'INVALID_IDENTIFIER':
    case 'INVALID_CONSTRAINT':
      return result('VALIDATION_FAILED', 'Jam atau lapangan pada jadwal tidak valid.');
    case 'POTENTIAL_PARTICIPANT_CONFLICT':
      return result('SCHEDULE_CONFLICT', `${names(schedule, violation.participantIds ?? [])} mungkin lolos ke pertandingan ${label(violation.itemIds[0])} sementara juga dijadwalkan di pertandingan ${label(violation.itemIds[1])}.`);
    default:
      return result('INTERNAL_ERROR', 'Data jadwal turnamen tidak konsisten.');
  }
}

const MAX_REPORTED = 20;

function summary(described: readonly DescribedViolation[]) {
  return described.slice(0, MAX_REPORTED).map(({ violation, message }) => ({
    code: violation.code,
    message,
    matchIds: violation.itemIds,
    ...(violation.resourceId === undefined ? {} : { courtId: violation.resourceId }),
    ...(violation.participantIds === undefined ? {} : { playerIds: violation.participantIds.filter((id) => !id.startsWith('team:')) }),
  }));
}

export interface CheckedScheduleChange {
  readonly result: ScheduleValidationResult;
  /** Advisories (unresolved knockout participants), for the audit trail. */
  readonly warnings: ReturnType<typeof summary>;
}

/**
 * Validates the change and throws the first hard violation as an API error, with every
 * violation (up to 20) in its details. `plan` prefixes the message for a whole plan.
 */
export function assertTournamentScheduleChange(schedule: TournamentSchedule, assignments: readonly ScheduleAssignment[], mode: 'single' | 'plan' = 'single'): CheckedScheduleChange {
  const proposal = propose(schedule, assignments);
  const result = validateTournamentScheduleChange(schedule, assignments);
  const changed = new Set(assignments.map((assignment) => assignment.matchId));
  const warnings = summary(result.warnings.map((warning) => describeViolation(schedule, proposal, changed, warning)));
  if (result.valid) return { result, warnings };

  const described = result.violations.map((violation) => describeViolation(schedule, proposal, changed, violation));
  const first = described[0]!;
  const subject = schedule.fixtures.get(first.violation.itemIds.find((id) => changed.has(id)) ?? '');
  const message = mode === 'plan'
    ? `Jadwal otomatis tidak disimpan karena ada ${described.length} bentrok.${subject === undefined ? '' : ` Pertandingan #${subject.matchNumber} (${subject.categoryCode}):`} ${first.message}`
    : first.message;
  throw new ApplicationError(first.code, message, { violations: summary(described), participantCoverage: result.participantCoverage });
}

// ---------------------------------------------------------------------------
// Solver input (Phase S3)
// ---------------------------------------------------------------------------

export interface SolverScope {
  /** New placements start at or after this instant. */
  readonly startAt: string;
  /** New placements end by this instant; null: the end of the last session. */
  readonly endAt: string | null;
  /** Fixtures to plan; null: every category. */
  readonly categoryIds: readonly string[] | null;
  /** Courts new placements may use; null: every live, available court. */
  readonly courtIds: readonly string[] | null;
  readonly keepExistingBookings: boolean;
}

export interface TournamentSolverInput {
  readonly input: SolverInput;
  /** The planned fixtures (in scope), by match number: each appears in a run's assignments. */
  readonly scopeIds: readonly string[];
  readonly horizon: TimeInterval;
}

/**
 * Maps the tournament schedule onto the solver's model. Throws `VALIDATION_FAILED`
 * (Indonesian) when there is no time to plan in: no sessions and no end, or an end
 * that is not after the start.
 */
export function buildTournamentSolverInput(schedule: TournamentSchedule, scope: SolverScope): TournamentSolverInput {
  const lastSessionEnd = schedule.sessions.reduce<string | null>((latest, session) => (latest === null || Date.parse(session.endsAt) > Date.parse(latest) ? session.endsAt : latest), null);
  const end = scope.endAt ?? lastSessionEnd;
  if (end === null) fail('VALIDATION_FAILED', 'Turnamen belum punya sesi. Tambahkan sesi pertandingan, atau isi batas akhir waktu perencanaan.');
  if (Date.parse(end) <= Date.parse(scope.startAt)) fail('VALIDATION_FAILED', 'Tidak ada waktu untuk direncanakan: batas akhir harus setelah waktu mulai perencanaan, dan harus masih ada sesi setelahnya.');
  const horizon = { start: new Date(Date.parse(scope.startAt)).toISOString(), end: new Date(Date.parse(end)).toISOString() };

  const categories = scope.categoryIds === null ? null : new Set(scope.categoryIds);
  const items: SolverItem[] = [];
  const scopeIds: string[] = [];
  for (const item of schedule.baseline) {
    const info = schedule.fixtures.get(item.id);
    if (info === undefined) continue;
    const booking = item.resourceId !== undefined && item.resourceId !== null && item.interval !== undefined && item.interval !== null
      ? { resourceId: item.resourceId, start: item.interval.start, end: item.interval.end }
      : null;
    const common = { id: item.id, participantIds: item.participantIds ?? [], hasUnresolvedParticipants: item.hasUnresolvedParticipants === true };
    if (categories !== null && !categories.has(info.categoryId)) {
      // Out of scope: its booking stays exactly where it is; unbooked, it is not part of this plan.
      if (booking !== null) items.push({ ...common, durationMinutes: info.durationMinutes, locked: true, assignment: booking });
      continue;
    }
    scopeIds.push(item.id);
    if (item.locked === true) {
      items.push({ ...common, durationMinutes: info.durationMinutes, locked: true, assignment: booking });
      continue;
    }
    items.push({
      ...common,
      durationMinutes: info.newBookingDurationMinutes,
      assignment: booking,
      ...(scope.courtIds === null ? {} : { eligibleResourceIds: scope.courtIds }),
      sequence: info.roundNumber * 1_000_000 + info.matchNumber,
    });
  }
  const included = new Set(items.map((item) => item.id));
  const byNumber = (left: string, right: string) => (schedule.fixtures.get(left)?.matchNumber ?? 0) - (schedule.fixtures.get(right)?.matchNumber ?? 0) || (left < right ? -1 : left > right ? 1 : 0);
  return {
    input: {
      items,
      resources: schedule.resources,
      dependencies: schedule.dependencies.filter((dependency) => included.has(dependency.predecessorId) && included.has(dependency.successorId)),
      constraints: schedule.constraints,
      horizon,
    },
    scopeIds: scopeIds.sort(byNumber),
    horizon,
  };
}

/** A fixture as "#12 (MD)", for messages. */
export function fixtureLabel(schedule: TournamentSchedule, matchId: string): string {
  const info = schedule.fixtures.get(matchId);
  return info === undefined ? 'lain' : `#${info.matchNumber} (${info.categoryCode})`;
}

/** Why the solver could not place a fixture, in Indonesian, for the organiser. */
export function describeUnscheduledReason(schedule: TournamentSchedule, matchId: string, reason: UnscheduledReason): string {
  const info = schedule.fixtures.get(matchId);
  const related = (reason.relatedItemIds ?? []).slice(0, 4).map((id) => fixtureLabel(schedule, id)).join(', ');
  const courts = (reason.resourceIds ?? []).map((id) => schedule.courtNames.get(id)).filter((name): name is string => name !== undefined);
  switch (reason.code) {
    case 'INVALID_DURATION':
      return 'Perkiraan durasi pertandingan tidak valid.';
    case 'LOCKED_UNASSIGNED':
      return 'Pertandingan sedang berlangsung tanpa lapangan atau jam, sehingga tidak dijadwalkan ulang.';
    case 'DEPENDENCY_CYCLE':
      return 'Urutan pertandingan pada bagan saling menunggu (siklus), sehingga tidak bisa diurutkan.';
    case 'NO_ELIGIBLE_RESOURCE':
      return 'Tidak ada lapangan terpilih yang tersedia untuk pertandingan ini.';
    case 'NO_PLANNING_WINDOW':
      return 'Tidak ada sesi tersisa dalam rentang waktu perencanaan.';
    case 'DURATION_EXCEEDS_WINDOWS':
      return `Perkiraan durasinya (${info?.newBookingDurationMinutes ?? schedule.matchDurationMinutes} menit) lebih panjang dari setiap sesi yang tersisa.`;
    case 'RESOURCE_UNAVAILABLE':
      return `${courts.length === 1 ? courts[0]! : 'Semua lapangan'} ditutup di setiap waktu sesi yang cukup panjang.`;
    case 'LOCKED_BOOKING_CONFLICT':
      return `Jadwal yang dikunci atau sedang berlangsung${related === '' ? '' : ` (${related})`} menutup setiap waktu yang mungkin.`;
    case 'DEPENDENCY_UNSCHEDULED':
      return `Menunggu pertandingan ${related} yang belum mendapat jadwal; pesertanya ditentukan oleh pertandingan itu.`;
    case 'DEPENDENCY_WINDOW':
      return `Tidak ada waktu di dalam sesi setelah pertandingan ${related === '' ? 'sebelumnya' : related} selesai (ditambah istirahat).`;
    case 'RESOURCE_CAPACITY':
      return 'Semua lapangan sudah terisi pertandingan lain pada setiap waktu yang memungkinkan.';
    case 'PARTICIPANT_CONFLICT':
      return `${names(schedule, reason.participantIds ?? [])} sudah dijadwalkan di pertandingan lain pada setiap waktu yang memungkinkan.`;
    case 'MINIMUM_REST_CONFLICT':
      return `${names(schedule, reason.participantIds ?? [])} tidak mendapat istirahat minimal ${schedule.minRestMinutes} menit pada waktu yang tersisa.`;
    case 'CHANGEOVER_CONFLICT':
      return `Jeda pergantian lapangan ${schedule.bufferMinutes} menit tidak menyisakan waktu yang cukup.`;
    case 'SEARCH_EXHAUSTED':
      return 'Pencarian tidak menemukan waktu: beberapa batasan sekaligus menghalangi. Susunan jadwal lain mungkin masih bisa memuatnya.';
    case 'VALIDATION_REJECTED':
      return 'Penempatan yang ditemukan ditolak oleh validasi akhir.';
    default:
      return 'Pertandingan tidak bisa dijadwalkan.';
  }
}
