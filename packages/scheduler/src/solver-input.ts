import { checkCycles } from './constraints.js';
import { canonicalJson, fnv1a64, type Canonical } from './fingerprint.js';
import { formatInstant, minutesToMs, parseInstant } from './instant.js';
import { compareText, normalize, type NormalizedResource } from './model.js';
import {
  DEFAULT_OBJECTIVE_WEIGHTS,
  DEFAULT_SOLVER_BUDGET,
  type ObjectiveWeights,
  type ResolvedSolverOptions,
  type SolverInput,
  type SolverInputIssue,
  type SolverItem,
  type SolverOptions,
} from './solver-types.js';
import type { ScheduledItem, ScheduleValidationInput, TimeInterval } from './types.js';

/**
 * Solver input normalisation. The validator's own normalisation does the structural
 * work (ids, duplicates, timestamps, constraints, dependencies, cycles), so the solver
 * and the validator can never disagree about what the input means. Everything comes out
 * sorted by id, so no later step can depend on the order the caller listed things in.
 */

export interface Span {
  readonly start: number;
  readonly end: number;
}

export interface SolverEdge {
  readonly predecessorId: string;
  readonly successorId: string;
  /** Required gap in ms, rest included where the dependency carries participants. */
  readonly gapMs: number;
  readonly carriesParticipants: boolean;
}

export interface PreparedItem {
  readonly id: string;
  readonly durationMs: number;
  readonly durationValid: boolean;
  /** Sorted, de-duplicated. */
  readonly participants: readonly string[];
  readonly unresolved: boolean;
  /** Known, available resources it may use, sorted. */
  readonly eligible: readonly string[];
  /** The ids it named, for diagnostics (sorted; may include unknown ones). */
  readonly requestedResources: readonly string[] | null;
  readonly locked: boolean;
  readonly current: { readonly resourceId: string; readonly start: number; readonly end: number } | null;
  /** Kept exactly where it is: locked with a booking, or any booking when keeping existing ones. */
  readonly fixed: boolean;
  readonly earliest: number;
  readonly due: number | null;
  readonly priority: number;
  readonly sequence: number;
}

export interface PreparedInput {
  /** Sorted by id. */
  readonly items: readonly PreparedItem[];
  readonly byId: ReadonlyMap<string, PreparedItem>;
  readonly resources: ReadonlyMap<string, NormalizedResource>;
  /** Sorted. */
  readonly resourceIds: readonly string[];
  readonly edges: readonly SolverEdge[];
  readonly predecessors: ReadonlyMap<string, readonly SolverEdge[]>;
  readonly successors: ReadonlyMap<string, readonly SolverEdge[]>;
  readonly restMs: number;
  readonly changeoverMs: number;
  /** Where new placements may go: planning windows ∩ horizon, sorted, never merged. */
  readonly windows: readonly Span[];
  /** The windows metrics are measured in: the planning windows, else the horizon. */
  readonly metricWindows: readonly Span[];
  /** The horizon start (or -∞): idle time before it is not the plan's doing. */
  readonly horizonStart: number;
  readonly granularityMs: number;
  readonly cycleIds: ReadonlySet<string>;
  /** Possible future participants of each unresolved item (via carrying predecessors). */
  readonly candidates: ReadonlyMap<string, readonly string[]>;
  /** Ancestors and descendants of an item (for potential-conflict exclusions). */
  readonly related: (id: string) => ReadonlySet<string>;
  readonly validation: ScheduleValidationInput;
  readonly fingerprint: string;
  readonly issues: readonly SolverInputIssue[];
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function resolveOptions(options: SolverOptions, issues: SolverInputIssue[]): ResolvedSolverOptions {
  const invalid = (what: string, value: unknown) => issues.push({ code: 'INVALID_OPTION', message: `${what} is invalid`, itemIds: [], value: String(value) });
  let seed = 1;
  if (options.seed !== undefined) {
    if (Number.isInteger(options.seed) && options.seed >= 0 && options.seed <= 0xffffffff) seed = options.seed;
    else invalid('The seed (an unsigned 32-bit integer)', options.seed);
  }
  let granularityMinutes = 5;
  if (options.granularityMinutes !== undefined) {
    if (Number.isInteger(options.granularityMinutes) && options.granularityMinutes >= 1 && options.granularityMinutes <= 1440) granularityMinutes = options.granularityMinutes;
    else invalid('The granularity (1–1440 whole minutes)', options.granularityMinutes);
  }
  const weights: Record<keyof ObjectiveWeights, number> = { ...DEFAULT_OBJECTIVE_WEIGHTS };
  for (const key of Object.keys(DEFAULT_OBJECTIVE_WEIGHTS) as (keyof ObjectiveWeights)[]) {
    const value = options.weights?.[key];
    if (value === undefined) continue;
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) weights[key] = value;
    else invalid(`The weight "${key}" (finite, zero or more)`, value);
  }
  const budget = { ...DEFAULT_SOLVER_BUDGET };
  for (const key of ['maxIterations', 'maxEvaluations'] as const) {
    const value = options.budget?.[key];
    if (value === undefined) continue;
    if (Number.isInteger(value) && value >= 0) budget[key] = value;
    else invalid(`The budget "${key}" (a whole number, zero or more)`, value);
  }
  const provisional = options.provisionalParticipants ?? 'AVOID';
  if (provisional !== 'AVOID' && provisional !== 'IGNORE') invalid('provisionalParticipants', provisional);
  return {
    seed,
    granularityMinutes,
    keepExistingAssignments: options.keepExistingAssignments === true,
    provisionalParticipants: provisional === 'IGNORE' ? 'IGNORE' : 'AVOID',
    weights,
    budget,
  };
}

function optionalInstant(value: string | undefined, issues: SolverInputIssue[], itemId: string, what: string): number | null {
  if (value === undefined) return null;
  const parsed = typeof value === 'string' ? parseInstant(value) : null;
  if (parsed === null) issues.push({ code: 'INVALID_ITEM_TIME', message: `Item "${itemId}" has an invalid ${what}`, itemIds: [itemId], value: String(value) });
  return parsed;
}

function currentInterval(item: SolverItem, durationMs: number): TimeInterval | null {
  const assignment = item.assignment;
  if (assignment === undefined || assignment === null) return null;
  if (assignment.end !== undefined) return { start: assignment.start, end: assignment.end };
  // Without a usable duration the booking has no length: the item is reported as such.
  if (durationMs <= 0) return null;
  const start = typeof assignment.start === 'string' ? parseInstant(assignment.start) : null;
  // Unreadable: passed through so the validator's normalisation reports it.
  if (start === null) return { start: assignment.start, end: assignment.start };
  return { start: assignment.start, end: formatInstant(start + durationMs) };
}

/** Clips each planning window to the horizon; with no windows, the horizon is the one window. */
function effectiveWindows(planning: readonly Span[] | null, horizon: Span | null): Span[] {
  if (planning === null) return horizon === null ? [] : [horizon];
  if (horizon === null) return [...planning];
  return planning
    .map((window) => ({ start: Math.max(window.start, horizon.start), end: Math.min(window.end, horizon.end) }))
    .filter((window) => window.end > window.start);
}

export function prepareInput(input: SolverInput, options: ResolvedSolverOptions, issues: SolverInputIssue[]): PreparedInput {
  const keep = options.keepExistingAssignments;

  // The validator's view of the existing bookings: its normalisation checks the input.
  const validationItems: ScheduledItem[] = input.items.map((item) => {
    const durationMs = minutesToMs(finiteNumber(item.durationMinutes, 0));
    const interval = currentInterval(item, durationMs);
    return {
      id: item.id,
      resourceId: interval === null ? null : item.assignment?.resourceId ?? null,
      interval,
      participantIds: item.participantIds ?? [],
      hasUnresolvedParticipants: item.hasUnresolvedParticipants === true,
      locked: item.locked === true || (keep && interval !== null),
    };
  });
  const validation: ScheduleValidationInput = {
    items: validationItems,
    resources: input.resources,
    dependencies: input.dependencies ?? [],
    constraints: input.constraints ?? {},
  };
  const normalized = normalize(validation);
  for (const finding of normalized.findings) {
    // A self-dependency is a cycle like any other: its items go unscheduled, the rest is planned.
    if (finding.code === 'DEPENDENCY_CYCLE') continue;
    issues.push({ code: finding.code, message: finding.message, itemIds: finding.itemIds, ...(finding.value === undefined ? {} : { value: finding.value }) });
  }

  let horizon: Span | null = null;
  if (input.horizon !== undefined) {
    const start = typeof input.horizon.start === 'string' ? parseInstant(input.horizon.start) : null;
    const end = typeof input.horizon.end === 'string' ? parseInstant(input.horizon.end) : null;
    if (start === null || end === null || end <= start) {
      issues.push({ code: 'INVALID_TIMESTAMP', message: 'The horizon must be two ISO-8601 instants with offsets, the end after the start', itemIds: [], value: `${String(input.horizon.start)}/${String(input.horizon.end)}` });
    } else {
      horizon = { start, end };
    }
  } else if (normalized.planningWindows === null) {
    issues.push({ code: 'MISSING_HORIZON', message: 'Without planning windows a horizon is required: the solver never invents working hours', itemIds: [] });
  }
  const planning = normalized.planningWindows?.map((window) => ({ start: window.start, end: window.end })) ?? null;
  const windows = effectiveWindows(planning, horizon);
  const metricWindows = planning ?? (horizon === null ? [] : [horizon]);

  const resourceIds = [...normalized.resources.keys()].sort(compareText);
  const usable = resourceIds.filter((id) => normalized.resources.get(id)!.available);

  const items: PreparedItem[] = [];
  const sorted = [...input.items].filter((item) => normalized.items.has(item.id)).sort((left, right) => compareText(left.id, right.id));
  for (const item of sorted) {
    const base = normalized.items.get(item.id)!;
    const durationValid = typeof item.durationMinutes === 'number' && Number.isFinite(item.durationMinutes) && item.durationMinutes > 0;
    const requested = item.eligibleResourceIds === undefined ? null : [...new Set(item.eligibleResourceIds.filter((id) => typeof id === 'string'))].sort(compareText);
    const eligible = requested === null ? usable : requested.filter((id) => normalized.resources.get(id)?.available === true);
    const current = base.intervalState === 'VALID' && base.resourceId !== null ? { resourceId: base.resourceId, start: base.start, end: base.end } : null;
    const earliest = optionalInstant(item.earliestStart, issues, item.id, 'earliest start');
    const due = optionalInstant(item.dueAt, issues, item.id, 'due time');
    items.push({
      id: item.id,
      durationMs: durationValid ? minutesToMs(item.durationMinutes) : 0,
      durationValid,
      participants: base.participantIds,
      unresolved: base.unresolved,
      eligible,
      requestedResources: requested,
      locked: item.locked === true,
      current,
      fixed: current !== null && (item.locked === true || keep),
      earliest: earliest ?? Number.NEGATIVE_INFINITY,
      due,
      priority: finiteNumber(item.priority, 0),
      sequence: finiteNumber(item.sequence, 0),
    });
  }
  const byId = new Map(items.map((item) => [item.id, item]));

  const edges: SolverEdge[] = normalized.dependencies.map((dependency) => ({
    predecessorId: dependency.predecessorId,
    successorId: dependency.successorId,
    gapMs: dependency.gapMs,
    carriesParticipants: dependency.carriesParticipants,
  }));
  const predecessors = new Map<string, SolverEdge[]>();
  const successors = new Map<string, SolverEdge[]>();
  for (const edge of edges) {
    predecessors.set(edge.successorId, [...(predecessors.get(edge.successorId) ?? []), edge]);
    successors.set(edge.predecessorId, [...(successors.get(edge.predecessorId) ?? []), edge]);
  }

  const cycleIds = new Set<string>();
  for (const finding of [...normalized.findings.filter((finding) => finding.code === 'DEPENDENCY_CYCLE'), ...checkCycles(normalized)]) {
    for (const id of finding.itemIds) cycleIds.add(id);
  }

  // Possible future participants, exactly as the validator's advisories derive them.
  const candidates = new Map<string, string[]>();
  for (const item of items) {
    if (!item.unresolved) continue;
    const found = new Set<string>();
    const visited = new Set<string>();
    const queue = (predecessors.get(item.id) ?? []).filter((edge) => edge.carriesParticipants).map((edge) => edge.predecessorId);
    while (queue.length > 0) {
      const id = queue.pop()!;
      if (visited.has(id)) continue;
      visited.add(id);
      const predecessor = byId.get(id);
      if (predecessor === undefined) continue;
      for (const participant of predecessor.participants) found.add(participant);
      if (predecessor.unresolved) queue.push(...(predecessors.get(id) ?? []).filter((edge) => edge.carriesParticipants).map((edge) => edge.predecessorId));
    }
    for (const known of item.participants) found.delete(known);
    if (found.size > 0) candidates.set(item.id, [...found].sort(compareText));
  }

  const relatedCache = new Map<string, Set<string>>();
  const reach = (from: string, links: ReadonlyMap<string, readonly SolverEdge[]>, pick: (edge: SolverEdge) => string, into: Set<string>) => {
    const queue = [from];
    while (queue.length > 0) {
      for (const edge of links.get(queue.pop()!) ?? []) {
        const next = pick(edge);
        if (!into.has(next)) {
          into.add(next);
          queue.push(next);
        }
      }
    }
  };
  const related = (id: string): ReadonlySet<string> => {
    let set = relatedCache.get(id);
    if (set === undefined) {
      set = new Set<string>();
      reach(id, predecessors, (edge) => edge.predecessorId, set);
      reach(id, successors, (edge) => edge.successorId, set);
      relatedCache.set(id, set);
    }
    return set;
  };

  const fingerprint = fnv1a64(canonicalJson({
    items: items.map((item): Canonical => ({
      id: item.id,
      durationMs: item.durationValid ? item.durationMs : `invalid:${String(input.items.find((raw) => raw.id === item.id)?.durationMinutes)}`,
      participants: item.participants,
      unresolved: item.unresolved,
      eligible: item.requestedResources,
      locked: item.locked,
      current: item.current === null ? null : [item.current.resourceId, item.current.start, item.current.end],
      earliest: Number.isFinite(item.earliest) ? item.earliest : null,
      due: item.due,
      priority: item.priority,
      sequence: item.sequence,
    })),
    resources: resourceIds.map((id): Canonical => {
      const resource = normalized.resources.get(id)!;
      return { id, available: resource.available, exclusive: resource.exclusive, unavailable: resource.unavailable.map((window) => [window.start, window.end]) };
    }),
    edges: edges.map((edge): Canonical => [edge.predecessorId, edge.successorId, edge.gapMs, edge.carriesParticipants]),
    restMs: normalized.restMs,
    changeoverMs: normalized.changeoverMs,
    planning: planning === null ? null : planning.map((window): Canonical => [window.start, window.end]),
    horizon: horizon === null ? null : [horizon.start, horizon.end],
  }));

  return {
    items,
    byId,
    resources: normalized.resources,
    resourceIds,
    edges,
    predecessors,
    successors,
    restMs: normalized.restMs,
    changeoverMs: normalized.changeoverMs,
    windows,
    metricWindows,
    horizonStart: horizon?.start ?? Number.NEGATIVE_INFINITY,
    granularityMs: minutesToMs(options.granularityMinutes),
    cycleIds,
    candidates,
    related,
    validation,
    fingerprint,
    issues,
  };
}
