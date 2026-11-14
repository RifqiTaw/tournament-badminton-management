import { formatInstant, minutesToMs, msToMinutes, parseInstant } from './instant.js';
import { compareText } from './model.js';
import type { Instant, SchedulingConstraints, SchedulingDependency, SchedulingResource } from './types.js';

/**
 * Live projection (Phase S6): what happens to a published schedule if nothing is moved.
 *
 * Given what has actually happened (actual starts and ends) and a single server-side
 * "as of" instant, every not-yet-started booking is pushed forward — in its published
 * order and on its published resource — only as far as reality forces it: the resource
 * is still occupied, a participant is still playing or resting, a predecessor has not
 * finished, a closure is in the way, or its time has simply passed. The result
 * separates facts (confirmed lateness, a running item past its planned length) from
 * estimates (projected ends of running items, projected starts of later ones).
 *
 * It never reassigns anything and never claims an estimate is a fact: projected ends of
 * running items are always marked `estimated`, and risks downstream of them are
 * `PROJECTED`, not violations. Pure and deterministic for the same input and `asOf`.
 */

export type LiveItemState = 'NOT_STARTED' | 'RUNNING' | 'COMPLETED' | 'CANCELLED';

export interface LiveItem {
  readonly id: string;
  /** Its published resource (none: not booked). */
  readonly resourceId?: string | null;
  /** Its published start (none: not booked). */
  readonly plannedStart?: Instant | null;
  /** Its planned length in minutes (the captured duration of its booking). */
  readonly plannedDurationMinutes: number;
  readonly participantIds?: readonly string[];
  readonly hasUnresolvedParticipants?: boolean;
  readonly state: LiveItemState;
  /** When it actually started (server time); none for a walkover or not started. */
  readonly actualStart?: Instant | null;
  /** When it actually finished (server time). */
  readonly actualEnd?: Instant | null;
}

export interface LiveProjectionInput {
  /** The single time source: the server's clock when the projection is made. */
  readonly asOf: Instant;
  readonly items: readonly LiveItem[];
  readonly resources: readonly SchedulingResource[];
  readonly dependencies?: readonly SchedulingDependency[];
  readonly constraints?: SchedulingConstraints;
}

export interface LiveProjectionOptions {
  /** Lateness below this is not reported (minutes). Default 5. */
  readonly delayGraceMinutes?: number;
  /**
   * A running item is assumed to need at least this many more minutes (default 5): its
   * projected end is the later of its planned end and `asOf` plus this tail. No score
   * model is used — the remaining length of a match is unknowable from its score alone.
   */
  readonly runningTailMinutes?: number;
}

export type LiveOperationalState = 'ON_TIME' | 'DELAYED' | 'AT_RISK' | 'DONE' | 'UNSCHEDULED';

export interface ProjectedItem {
  readonly id: string;
  readonly state: LiveItemState;
  readonly operational: LiveOperationalState;
  readonly resourceId: string | null;
  readonly plannedStart: Instant | null;
  readonly plannedEnd: Instant | null;
  readonly actualStart: Instant | null;
  readonly actualEnd: Instant | null;
  /** Where it is expected to run if nothing is moved (actual times where known). */
  readonly projectedStart: Instant | null;
  readonly projectedEnd: Instant | null;
  /** True when `projectedEnd` (and so anything after it) is an estimate, not a fact. */
  readonly estimated: boolean;
  readonly plannedDurationMinutes: number;
  /** Minutes since the actual start (running items). */
  readonly elapsedMinutes: number | null;
  /** Estimated minutes still to play (running items). */
  readonly remainingMinutes: number | null;
  /** Actual (or projected) start minus planned start; positive is late. */
  readonly startDelayMinutes: number | null;
}

export const LIVE_FINDING_CODES = [
  'START_MISSED',
  'OVERRUN',
  'CLOSURE_CONFLICT',
  'RESOURCE_RELEASE_RISK',
  'PARTICIPANT_BUSY_RISK',
  'PARTICIPANT_REST_RISK',
  'DEPENDENCY_RISK',
  'CLOSURE_RISK',
  'WINDOW_OVERRUN_RISK',
  'UNCERTAIN_END',
] as const;
export type LiveFindingCode = (typeof LIVE_FINDING_CODES)[number];

/**
 * `CONFIRMED`: already true now (a missed start, a running item past its planned length,
 * a booking inside a closure). `PROJECTED`: will happen if nothing is moved and the
 * estimates hold. `INFO`: context, e.g. an end that can only be estimated.
 */
export type LiveFindingSeverity = 'CONFIRMED' | 'PROJECTED' | 'INFO';

export interface LiveFinding {
  readonly code: LiveFindingCode;
  readonly severity: LiveFindingSeverity;
  /** The item affected first, then the item(s) causing it. */
  readonly itemIds: readonly string[];
  readonly resourceId?: string;
  readonly participantIds?: readonly string[];
  /** How many minutes late / over / short. */
  readonly minutes?: number;
  readonly message: string;
}

export interface ResourceOccupancy {
  readonly resourceId: string;
  /** The item running on it now, if any. */
  readonly runningItemId: string | null;
  /** When it is expected to be free again (end of the running item plus changeover); null if free now. */
  readonly projectedReleaseAt: Instant | null;
  readonly estimated: boolean;
  /** The next not-started booking on it, by projected start. */
  readonly nextItemId: string | null;
}

export interface LiveProjection {
  readonly asOf: Instant;
  readonly items: readonly ProjectedItem[];
  readonly findings: readonly LiveFinding[];
  readonly resources: readonly ResourceOccupancy[];
  readonly summary: {
    readonly running: number;
    readonly notStarted: number;
    readonly delayed: number;
    readonly atRisk: number;
    readonly completed: number;
    readonly plannedLastEnd: Instant | null;
    readonly projectedLastEnd: Instant | null;
    /** Σ max(0, projected start − planned start) over not-started bookings, minutes. */
    readonly totalProjectedDelayMinutes: number;
  };
  /** Items whose participants are not all known: never guaranteed clash-free. */
  readonly unresolvedItemIds: readonly string[];
}

const ORDER = new Map<LiveFindingCode, number>(LIVE_FINDING_CODES.map((code, index) => [code, index]));
const SEVERITY = { CONFIRMED: 0, PROJECTED: 1, INFO: 2 } as const;

interface Busy {
  readonly until: number;
  readonly by: string;
  /** True when `until` comes from an estimate. */
  readonly estimated: boolean;
}

export function projectLiveSchedule(input: LiveProjectionInput, options: LiveProjectionOptions = {}): LiveProjection {
  const asOf = parseInstant(input.asOf);
  if (asOf === null) throw new Error(`asOf is not an ISO-8601 instant with an offset: ${input.asOf}`);
  const grace = minutesToMs(options.delayGraceMinutes ?? 5);
  const tail = minutesToMs(options.runningTailMinutes ?? 5);
  const rest = minutesToMs(input.constraints?.minimumRestMinutes ?? 0);
  const changeover = minutesToMs(input.constraints?.resourceChangeoverMinutes ?? 0);
  const windows = (input.constraints?.planningWindows ?? []).flatMap((window) => {
    const start = parseInstant(window.start);
    const end = parseInstant(window.end);
    return start === null || end === null ? [] : [{ start, end }];
  }).sort((left, right) => left.start - right.start);
  const closures = new Map(input.resources.map((resource) => [resource.id, (resource.unavailableIntervals ?? []).flatMap((window) => {
    const start = parseInstant(window.start);
    const end = parseInstant(window.end);
    return start === null || end === null ? [] : [{ start, end }];
  }).sort((left, right) => left.start - right.start)]));
  const predecessors = new Map<string, SchedulingDependency[]>();
  for (const dependency of input.dependencies ?? []) predecessors.set(dependency.successorId, [...(predecessors.get(dependency.successorId) ?? []), dependency]);

  const items = [...input.items].sort((left, right) => compareText(left.id, right.id));
  const resourceFree = new Map<string, Busy>();
  const participantFree = new Map<string, Busy>();
  const projectedEndOf = new Map<string, Busy>();
  const findings: LiveFinding[] = [];
  const results = new Map<string, ProjectedItem>();
  const at = (ms: number | null) => (ms === null ? null : formatInstant(ms));
  const raise = (map: Map<string, Busy>, key: string, busy: Busy) => {
    const current = map.get(key);
    if (current === undefined || busy.until > current.until) map.set(key, busy);
  };
  const parsed = (value: Instant | null | undefined) => (value === null || value === undefined ? null : parseInstant(value));

  // 1. Facts: finished and running items occupy their resource and their participants.
  for (const item of items) {
    const plannedStart = parsed(item.plannedStart);
    const duration = minutesToMs(item.plannedDurationMinutes);
    const plannedEnd = plannedStart === null ? null : plannedStart + duration;
    const actualStart = parsed(item.actualStart);
    const actualEnd = parsed(item.actualEnd);
    const resourceId = item.resourceId ?? null;
    const base = { id: item.id, state: item.state, resourceId, plannedStart: at(plannedStart), plannedEnd: at(plannedEnd), actualStart: at(actualStart), actualEnd: at(actualEnd), plannedDurationMinutes: item.plannedDurationMinutes };
    if (item.state === 'CANCELLED' || item.state === 'COMPLETED') {
      if (item.state === 'COMPLETED' && actualStart !== null && actualEnd !== null) {
        // Played: the resource needs its changeover and the players their rest after it.
        if (resourceId !== null) raise(resourceFree, resourceId, { until: actualEnd + changeover, by: item.id, estimated: false });
        for (const participant of item.participantIds ?? []) raise(participantFree, participant, { until: actualEnd + rest, by: item.id, estimated: false });
      }
      if (actualEnd !== null) projectedEndOf.set(item.id, { until: actualEnd, by: item.id, estimated: false });
      results.set(item.id, { ...base, operational: 'DONE', projectedStart: at(actualStart), projectedEnd: at(actualEnd), estimated: false, elapsedMinutes: null, remainingMinutes: null, startDelayMinutes: actualStart !== null && plannedStart !== null ? msToMinutes(actualStart - plannedStart) : null });
      continue;
    }
    if (item.state === 'RUNNING') {
      const start = actualStart ?? plannedStart ?? asOf;
      const plannedFinish = start + duration;
      const end = Math.max(plannedFinish, asOf + tail);
      if (resourceId !== null) raise(resourceFree, resourceId, { until: end + changeover, by: item.id, estimated: true });
      for (const participant of item.participantIds ?? []) raise(participantFree, participant, { until: end + rest, by: item.id, estimated: true });
      projectedEndOf.set(item.id, { until: end, by: item.id, estimated: true });
      const delay = plannedStart === null ? null : start - plannedStart;
      if (asOf > plannedFinish) {
        findings.push({ code: 'OVERRUN', severity: 'CONFIRMED', itemIds: [item.id], ...(resourceId === null ? {} : { resourceId }), minutes: msToMinutes(asOf - plannedFinish), message: `Item "${item.id}" has run ${msToMinutes(asOf - plannedFinish)} minutes past its planned length` });
      }
      findings.push({ code: 'UNCERTAIN_END', severity: 'INFO', itemIds: [item.id], ...(resourceId === null ? {} : { resourceId }), message: `Item "${item.id}" is running; its end is estimated, not known` });
      results.set(item.id, {
        ...base,
        operational: delay !== null && delay > grace ? 'DELAYED' : asOf > plannedFinish ? 'AT_RISK' : 'ON_TIME',
        projectedStart: at(start),
        projectedEnd: at(end),
        estimated: true,
        elapsedMinutes: msToMinutes(Math.max(0, asOf - start)),
        remainingMinutes: msToMinutes(end - asOf),
        startDelayMinutes: delay === null ? null : msToMinutes(delay),
      });
    }
  }

  // 2. Not started, in published order: each starts as early as reality lets it.
  const waiting = items
    .filter((item) => item.state === 'NOT_STARTED' && parsed(item.plannedStart) !== null)
    .sort((left, right) => parsed(left.plannedStart)! - parsed(right.plannedStart)! || compareText(left.id, right.id));
  for (const item of waiting) {
    const plannedStart = parsed(item.plannedStart)!;
    const duration = minutesToMs(item.plannedDurationMinutes);
    const resourceId = item.resourceId ?? null;
    const causes: Array<{ code: LiveFindingCode; until: number; by: string; estimated: boolean; participantIds?: string[] }> = [];
    let start = plannedStart;
    if (asOf > plannedStart) {
      start = asOf;
      if (asOf - plannedStart > grace) {
        findings.push({ code: 'START_MISSED', severity: 'CONFIRMED', itemIds: [item.id], ...(resourceId === null ? {} : { resourceId }), minutes: msToMinutes(asOf - plannedStart), message: `Item "${item.id}" has not started ${msToMinutes(asOf - plannedStart)} minutes after its published start` });
      }
    }
    const resourceBusy = resourceId === null ? undefined : resourceFree.get(resourceId);
    if (resourceBusy !== undefined && resourceBusy.until > plannedStart) causes.push({ code: 'RESOURCE_RELEASE_RISK', until: resourceBusy.until, by: resourceBusy.by, estimated: resourceBusy.estimated });
    for (const participant of item.participantIds ?? []) {
      const busy = participantFree.get(participant);
      if (busy === undefined || busy.until <= plannedStart) continue;
      // Still playing at the published start, or only short of rest.
      const playingUntil = busy.until - rest;
      causes.push({ code: playingUntil > plannedStart ? 'PARTICIPANT_BUSY_RISK' : 'PARTICIPANT_REST_RISK', until: busy.until, by: busy.by, estimated: busy.estimated, participantIds: [participant] });
    }
    for (const dependency of predecessors.get(item.id) ?? []) {
      const predecessor = projectedEndOf.get(dependency.predecessorId);
      if (predecessor === undefined) continue;
      const gap = Math.max(minutesToMs(dependency.minimumGapMinutes ?? 0), dependency.carriesParticipants === true ? rest : 0);
      if (predecessor.until + gap > plannedStart) causes.push({ code: 'DEPENDENCY_RISK', until: predecessor.until + gap, by: dependency.predecessorId, estimated: predecessor.estimated });
    }
    for (const cause of causes) start = Math.max(start, cause.until);
    // A closure in the way pushes it past the closure (repeatedly, in order).
    const ownClosures = resourceId === null ? [] : closures.get(resourceId) ?? [];
    for (const closure of ownClosures) {
      if (start < closure.end && closure.start < start + duration) {
        if (closure.start < plannedStart + duration && plannedStart < closure.end) {
          findings.push({ code: 'CLOSURE_CONFLICT', severity: 'CONFIRMED', itemIds: [item.id], ...(resourceId === null ? {} : { resourceId }), message: `Item "${item.id}" is booked inside an unavailable time of its resource` });
        } else {
          causes.push({ code: 'CLOSURE_RISK', until: closure.end, by: item.id, estimated: false });
        }
        start = closure.end;
      }
    }
    const end = start + duration;
    const estimated = causes.some((cause) => cause.estimated);
    const delay = start - plannedStart;
    if (delay > grace) {
      // Report the binding cause(s): those that alone push it this far.
      for (const cause of causes.filter((entry) => entry.until >= start - 1)) {
        findings.push({
          code: cause.code,
          severity: 'PROJECTED',
          itemIds: cause.by === item.id ? [item.id] : [item.id, cause.by],
          ...(resourceId === null ? {} : { resourceId }),
          ...(cause.participantIds === undefined ? {} : { participantIds: cause.participantIds }),
          minutes: msToMinutes(delay),
          message: `Item "${item.id}" is projected to start ${msToMinutes(delay)} minutes late (${cause.code})`,
        });
      }
    }
    const window = windows.find((candidate) => candidate.start <= plannedStart && plannedStart < candidate.end) ?? windows.find((candidate) => candidate.start <= start && start < candidate.end);
    if (window !== undefined && end > window.end) {
      findings.push({ code: 'WINDOW_OVERRUN_RISK', severity: 'PROJECTED', itemIds: [item.id], ...(resourceId === null ? {} : { resourceId }), minutes: msToMinutes(end - window.end), message: `Item "${item.id}" is projected to end ${msToMinutes(end - window.end)} minutes after its planning window` });
    }
    if (resourceId !== null) raise(resourceFree, resourceId, { until: end + changeover, by: item.id, estimated });
    for (const participant of item.participantIds ?? []) raise(participantFree, participant, { until: end + rest, by: item.id, estimated });
    projectedEndOf.set(item.id, { until: end, by: item.id, estimated });
    results.set(item.id, {
      id: item.id,
      state: item.state,
      operational: asOf - plannedStart > grace ? 'DELAYED' : delay > grace ? 'AT_RISK' : 'ON_TIME',
      resourceId,
      plannedStart: at(plannedStart),
      plannedEnd: at(plannedStart + duration),
      actualStart: null,
      actualEnd: null,
      projectedStart: at(start),
      projectedEnd: at(end),
      estimated,
      plannedDurationMinutes: item.plannedDurationMinutes,
      elapsedMinutes: null,
      remainingMinutes: null,
      startDelayMinutes: msToMinutes(delay),
    });
  }
  for (const item of items) {
    if (results.has(item.id)) continue;
    results.set(item.id, { id: item.id, state: item.state, operational: 'UNSCHEDULED', resourceId: item.resourceId ?? null, plannedStart: null, plannedEnd: null, actualStart: null, actualEnd: null, projectedStart: null, projectedEnd: null, estimated: false, plannedDurationMinutes: item.plannedDurationMinutes, elapsedMinutes: null, remainingMinutes: null, startDelayMinutes: null });
  }

  const projected = items.map((item) => results.get(item.id)!);
  const running = projected.filter((item) => item.state === 'RUNNING');
  const nextOn = new Map<string, string>();
  for (const item of [...projected].filter((entry) => entry.state === 'NOT_STARTED' && entry.projectedStart !== null && entry.resourceId !== null).sort((left, right) => parseInstant(left.projectedStart!)! - parseInstant(right.projectedStart!)! || compareText(left.id, right.id))) {
    if (!nextOn.has(item.resourceId!)) nextOn.set(item.resourceId!, item.id);
  }
  const resources: ResourceOccupancy[] = [...input.resources].sort((left, right) => compareText(left.id, right.id)).map((resource) => {
    const runningItem = running.find((item) => item.resourceId === resource.id) ?? null;
    return {
      resourceId: resource.id,
      runningItemId: runningItem?.id ?? null,
      projectedReleaseAt: runningItem === null ? null : formatInstant(parseInstant(runningItem.projectedEnd!)! + changeover),
      estimated: runningItem !== null,
      nextItemId: nextOn.get(resource.id) ?? null,
    };
  });
  const ends = (pick: (item: ProjectedItem) => Instant | null) => {
    const values = projected.filter((item) => item.state !== 'CANCELLED').map(pick).filter((value): value is Instant => value !== null).map((value) => parseInstant(value)!);
    return values.length === 0 ? null : formatInstant(Math.max(...values));
  };
  findings.sort((left, right) => SEVERITY[left.severity] - SEVERITY[right.severity] || ORDER.get(left.code)! - ORDER.get(right.code)! || compareText(left.itemIds.join('\u0000'), right.itemIds.join('\u0000')) || compareText((left.participantIds ?? []).join(','), (right.participantIds ?? []).join(',')));
  return {
    asOf: formatInstant(asOf),
    items: projected,
    findings,
    resources,
    summary: {
      running: running.length,
      notStarted: projected.filter((item) => item.state === 'NOT_STARTED').length,
      delayed: projected.filter((item) => item.operational === 'DELAYED').length,
      atRisk: projected.filter((item) => item.operational === 'AT_RISK').length,
      completed: projected.filter((item) => item.state === 'COMPLETED').length,
      plannedLastEnd: ends((item) => item.plannedEnd),
      projectedLastEnd: ends((item) => item.projectedEnd),
      totalProjectedDelayMinutes: projected.filter((item) => item.state === 'NOT_STARTED' && item.startDelayMinutes !== null).reduce((sum, item) => sum + Math.max(0, item.startDelayMinutes!), 0),
    },
    unresolvedItemIds: items.filter((item) => item.hasUnresolvedParticipants === true && item.state !== 'COMPLETED' && item.state !== 'CANCELLED').map((item) => item.id),
  };
}
