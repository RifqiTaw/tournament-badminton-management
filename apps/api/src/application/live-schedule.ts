import {
  projectLiveSchedule,
  validateSchedule,
  type LiveFinding,
  type LiveItem,
  type LiveProjection,
  type ObjectiveWeights,
  type ScheduledItem,
  type SolverInput,
  type SolverItem,
} from '@tournament/scheduler';

import { fixtureLabel, type TournamentSchedule } from './tournament-schedule.js';

/** One live finding in Indonesian, from the organiser's point of view. */
export function describeLiveFinding(schedule: TournamentSchedule, finding: LiveFinding): string {
  const [subject, cause] = finding.itemIds;
  const self = subject === undefined ? 'Pertandingan' : `Pertandingan ${fixtureLabel(schedule, subject)}`;
  const other = cause === undefined ? 'sebelumnya' : fixtureLabel(schedule, cause);
  const court = finding.resourceId === undefined ? 'lapangannya' : schedule.courtNames.get(finding.resourceId) ?? 'lapangannya';
  const minutes = finding.minutes === undefined ? '' : ` ${Math.round(finding.minutes)} menit`;
  switch (finding.code) {
    case 'START_MISSED':
      return `${self} belum dimulai,${minutes} lewat dari jadwal terbit.`;
    case 'OVERRUN':
      return `${self} sudah berjalan${minutes} melebihi perkiraan durasinya.`;
    case 'CLOSURE_CONFLICT':
      return `${self} terjadwal di ${court} saat lapangan ditutup.`;
    case 'RESOURCE_RELEASE_RISK':
      return `${self} diperkirakan mundur${minutes}: ${court} masih dipakai pertandingan ${other}.`;
    case 'PARTICIPANT_BUSY_RISK':
      return `${self} diperkirakan mundur${minutes}: pemainnya masih bermain di pertandingan ${other}.`;
    case 'PARTICIPANT_REST_RISK':
      return `${self} diperkirakan mundur${minutes}: pemainnya butuh istirahat ${schedule.minRestMinutes} menit setelah pertandingan ${other}.`;
    case 'DEPENDENCY_RISK':
      return `${self} diperkirakan mundur${minutes}: menunggu pemenang pertandingan ${other}.`;
    case 'CLOSURE_RISK':
      return `${self} diperkirakan mundur${minutes}: keterlambatan membuatnya bertabrakan dengan penutupan ${court}.`;
    case 'WINDOW_OVERRUN_RISK':
      return `${self} diperkirakan selesai${minutes} setelah sesi berakhir.`;
    case 'UNCERTAIN_END':
      return `${self} sedang berlangsung; waktu selesainya hanya perkiraan.`;
    default:
      return `${self}: ${finding.message}`;
  }
}

/**
 * The live-operations adapter (Phase S6). Maps the tournament's real progress onto the
 * scheduler's generic live projection, and turns running matches into reservations.
 *
 * Time source: one server-side instant (`context.now()`), passed in as `asOf`. Actual
 * starts and ends are the server's own `started_at`/`completed_at`; no client clock is
 * ever read.
 *
 * Estimation policy (documented, deliberately simple):
 * - a running match ends at the later of its planned end (actual start + its captured
 *   duration) and `asOf + RUNNING_TAIL_MINUTES`. The score is not used: no validated
 *   duration model exists, so remaining time is never inferred from it;
 * - lateness under `DELAY_GRACE_MINUTES` is not reported;
 * - a walkover (finished, never started) occupies nothing;
 * - a TEAM tie occupies its court from its first rubber's start for all its rubbers'
 *   planned length; a RELAY match for one match length.
 */

export const LIVE_POLICY = { delayGraceMinutes: 5, runningTailMinutes: 5 } as const;

export type ReplanStrategy = 'MINIMAL_DISRUPTION' | 'OPTIMIZE_REMAINING';

/** Weights per strategy; every metric is in minutes except changes (per fixture). */
export const STRATEGY_WEIGHTS: Record<ReplanStrategy, Partial<ObjectiveWeights>> = {
  // Keep as much as possible exactly where it is, then move as little as possible.
  MINIMAL_DISRUPTION: { changedAssignments: 100, resourceChanges: 20, displacement: 1, makespan: 1, participantWait: 0.2, resourceIdle: 0.2, utilizationImbalance: 0 },
  // Finish the remaining schedule well; changes still cost a little, so they are not free.
  OPTIMIZE_REMAINING: { makespan: 10, participantWait: 1, resourceIdle: 1, utilizationImbalance: 1, changedAssignments: 5, displacement: 0.1, resourceChanges: 2 },
};

function stateOf(status: string): LiveItem['state'] {
  if (status === 'IN_PROGRESS') return 'RUNNING';
  if (status === 'COMPLETED') return 'COMPLETED';
  if (status === 'CANCELLED') return 'CANCELLED';
  return 'NOT_STARTED';
}

/** Every non-rubber fixture with its booking and what has actually happened to it. */
export function projectTournament(schedule: TournamentSchedule, asOf: string): LiveProjection {
  const items: LiveItem[] = [...schedule.fixtures].map(([id, info]) => ({
    id,
    resourceId: info.courtId,
    plannedStart: info.scheduledAt,
    plannedDurationMinutes: info.durationMinutes,
    participantIds: info.participantIds,
    hasUnresolvedParticipants: info.teamIds.length < 2,
    state: stateOf(info.status),
    actualStart: info.startedAt,
    actualEnd: info.completedAt,
  }));
  return projectLiveSchedule({
    asOf,
    items,
    resources: schedule.resources,
    dependencies: schedule.dependencies,
    constraints: schedule.constraints,
  }, LIVE_POLICY);
}

export interface LiveReservations {
  /** Running fixtures: their court from the actual start to the projected (estimated) end. */
  readonly running: ReadonlyMap<string, { readonly courtId: string; readonly start: string; readonly end: string }>;
  /** Recently finished fixtures whose players are still owed their rest. */
  readonly recent: readonly ScheduledItem[];
}

export function liveReservations(schedule: TournamentSchedule, projection: LiveProjection): LiveReservations {
  const running = new Map<string, { courtId: string; start: string; end: string }>();
  const recent: ScheduledItem[] = [];
  const asOf = Date.parse(projection.asOf);
  const rest = schedule.minRestMinutes * 60_000;
  for (const item of projection.items) {
    const info = schedule.fixtures.get(item.id);
    if (info === undefined) continue;
    if (item.state === 'RUNNING' && item.resourceId !== null && item.projectedStart !== null && item.projectedEnd !== null) {
      running.set(item.id, { courtId: item.resourceId, start: item.projectedStart, end: item.projectedEnd });
    }
    if (item.state === 'COMPLETED' && item.actualStart !== null && item.actualEnd !== null && Date.parse(item.actualEnd) + Math.max(rest, schedule.bufferMinutes * 60_000) > asOf) {
      recent.push({ id: `finished:${item.id}`, resourceId: item.resourceId, interval: { start: item.actualStart, end: item.actualEnd }, participantIds: info.participantIds, locked: true });
    }
  }
  return { running, recent };
}

/** The baseline with running matches at their real (projected) occupancy, plus recent finishes. */
export function withReservations(baseline: readonly ScheduledItem[], reservations: LiveReservations): ScheduledItem[] {
  return [
    ...baseline.map((item) => {
      const reserved = reservations.running.get(item.id);
      return reserved === undefined ? item : { ...item, resourceId: reserved.courtId, interval: { start: reserved.start, end: reserved.end }, locked: true };
    }),
    ...reservations.recent,
  ];
}

/**
 * Bookings that cannot stand as published: not started, not locked, and either their
 * start has passed or they break a hard rule against what is running, recently played
 * and every other booking that stays. Grows until the bookings that stay are valid.
 */
export function affectedFixtures(schedule: TournamentSchedule, reservations: LiveReservations, asOf: string): Set<string> {
  const now = Date.parse(asOf);
  const base = withReservations(schedule.baseline, reservations);
  const movable = new Set(schedule.baseline.filter((item) => item.locked !== true && item.interval !== null && item.interval !== undefined && item.resourceId !== null && item.resourceId !== undefined).map((item) => item.id));
  const affected = new Set([...movable].filter((id) => {
    const item = schedule.baseline.find((entry) => entry.id === id)!;
    return Date.parse(item.interval!.start) < now;
  }));
  for (let round = 0; round <= movable.size; round += 1) {
    const kept = base.filter((item) => !affected.has(item.id));
    const result = validateSchedule({ items: kept, resources: schedule.resources, dependencies: schedule.dependencies.filter((dependency) => !affected.has(dependency.predecessorId) && !affected.has(dependency.successorId)), constraints: schedule.constraints });
    const next = [...new Set(result.violations.flatMap((violation) => violation.itemIds))].filter((id) => movable.has(id) && !affected.has(id));
    if (next.length === 0) break;
    for (const id of next) affected.add(id);
  }
  return affected;
}

export interface LiveReplanInput {
  readonly input: SolverInput;
  readonly scopeIds: readonly string[];
  readonly affectedIds: readonly string[];
  readonly preservedIds: readonly string[];
  readonly horizon: { readonly start: string; readonly end: string };
}

/**
 * The solver input for a live replan. Running matches are fixed reservations at their
 * real start and projected end; locked bookings stay; recent finishes keep their
 * players resting. `movable` decides which not-started bookings the solver may change:
 * the affected ones only (minimal disruption, first stage) or every one (broader).
 * New placements start no earlier than `asOf` and end by the last session (or a day
 * after `asOf` when there are no sessions).
 */
export function buildLiveReplanInput(schedule: TournamentSchedule, reservations: LiveReservations, asOf: string, movable: ReadonlySet<string> | 'ALL'): LiveReplanInput {
  const lastSessionEnd = schedule.sessions.reduce<number | null>((latest, session) => Math.max(latest ?? 0, Date.parse(session.endsAt)), null);
  const end = Math.max(lastSessionEnd ?? Date.parse(asOf) + 86_400_000, Date.parse(asOf) + 60_000);
  const items: SolverItem[] = [];
  const scopeIds: string[] = [];
  const preserved: string[] = [];
  for (const item of schedule.baseline) {
    const info = schedule.fixtures.get(item.id);
    if (info === undefined) continue;
    scopeIds.push(item.id);
    const common = { id: item.id, participantIds: item.participantIds ?? [], hasUnresolvedParticipants: item.hasUnresolvedParticipants === true };
    const reserved = reservations.running.get(item.id);
    const booking = item.resourceId !== undefined && item.resourceId !== null && item.interval !== undefined && item.interval !== null ? { resourceId: item.resourceId, start: item.interval.start, end: item.interval.end } : null;
    if (reserved !== undefined) {
      preserved.push(item.id);
      items.push({ ...common, durationMinutes: info.durationMinutes, locked: true, assignment: { resourceId: reserved.courtId, start: reserved.start, end: reserved.end } });
      continue;
    }
    if (item.locked === true) {
      preserved.push(item.id);
      items.push({ ...common, durationMinutes: info.durationMinutes, locked: true, assignment: booking });
      continue;
    }
    const mayMove = movable === 'ALL' || movable.has(item.id) || booking === null;
    if (!mayMove) {
      // Stays exactly as published (minimal disruption).
      items.push({ ...common, durationMinutes: info.durationMinutes, locked: true, assignment: booking });
      continue;
    }
    items.push({ ...common, durationMinutes: info.newBookingDurationMinutes, assignment: booking, sequence: info.roundNumber * 1_000_000 + info.matchNumber });
  }
  for (const finished of reservations.recent) {
    const interval = finished.interval!;
    if (finished.resourceId === null || finished.resourceId === undefined) continue;
    items.push({ id: finished.id, durationMinutes: Math.max(1, Math.round((Date.parse(interval.end) - Date.parse(interval.start)) / 60_000)), participantIds: finished.participantIds ?? [], locked: true, assignment: { resourceId: finished.resourceId, start: interval.start, end: interval.end } });
  }
  const included = new Set(items.map((item) => item.id));
  const horizon = { start: new Date(Date.parse(asOf)).toISOString(), end: new Date(end).toISOString() };
  return {
    input: {
      items,
      resources: schedule.resources,
      dependencies: schedule.dependencies.filter((dependency) => included.has(dependency.predecessorId) && included.has(dependency.successorId)),
      constraints: schedule.constraints,
      horizon,
    },
    scopeIds,
    affectedIds: movable === 'ALL' ? [] : [...movable].sort(),
    preservedIds: preserved.sort(),
    horizon,
  };
}
