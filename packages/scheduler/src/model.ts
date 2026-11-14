import { minutesToMs, parseInstant } from './instant.js';
import {
  SCHEDULE_VIOLATION_CODES,
  type ScheduleValidationInput,
  type ScheduleViolation,
  type ScheduleViolationCode,
  type ScheduledItem,
  type TimeInterval,
  type ViolationSeverity,
} from './types.js';

/**
 * Input normalisation: everything the constraint checks need, in a shape that cannot
 * depend on input order, plus the input problems found on the way. Anything malformed
 * is reported and left out of the checks it would make meaningless; it is never
 * silently repaired into something that looks valid.
 */

export type IntervalState = 'NONE' | 'VALID' | 'INVALID';

export interface NormalizedItem {
  readonly id: string;
  readonly resourceId: string | null;
  readonly intervalState: IntervalState;
  /** Epoch milliseconds; meaningful only when `intervalState` is `VALID`. */
  readonly start: number;
  readonly end: number;
  /** Sorted, de-duplicated. */
  readonly participantIds: readonly string[];
  readonly unresolved: boolean;
  readonly locked: boolean;
}

/** A parsed window; `label` is the original `start/end` text, for reporting. */
export interface NormalizedWindow {
  readonly start: number;
  readonly end: number;
  readonly label: string;
}

export interface NormalizedResource {
  readonly available: boolean;
  readonly exclusive: boolean;
  readonly unavailable: readonly NormalizedWindow[];
}

export interface NormalizedDependency {
  readonly predecessorId: string;
  readonly successorId: string;
  readonly carriesParticipants: boolean;
  /** The required gap, rest included where it applies. */
  readonly gapMs: number;
}

export interface NormalizedInput {
  readonly items: ReadonlyMap<string, NormalizedItem>;
  /** Ids given to more than one item: reported, and excluded from every check. */
  readonly duplicateItemIds: ReadonlySet<string>;
  readonly resources: ReadonlyMap<string, NormalizedResource>;
  readonly dependencies: readonly NormalizedDependency[];
  readonly restMs: number;
  readonly changeoverMs: number;
  /** `null` when no planning windows were given (no window constraint). */
  readonly planningWindows: readonly NormalizedWindow[] | null;
  readonly findings: ScheduleViolation[];
}

type ViolationFields = Omit<ScheduleViolation, 'code' | 'severity' | 'message' | 'itemIds'> & {
  readonly itemIds?: readonly string[];
};

export function violation(
  code: ScheduleViolationCode,
  message: string,
  fields: ViolationFields = {},
  severity: ViolationSeverity = 'ERROR',
): ScheduleViolation {
  const result: { -readonly [K in keyof ScheduleViolation]: ScheduleViolation[K] } = {
    code,
    severity,
    message,
    itemIds: [...(fields.itemIds ?? [])].sort(compareText),
  };
  if (fields.resourceId !== undefined) result.resourceId = fields.resourceId;
  if (fields.participantIds !== undefined) result.participantIds = [...fields.participantIds].sort(compareText);
  if (fields.predecessorId !== undefined) result.predecessorId = fields.predecessorId;
  if (fields.successorId !== undefined) result.successorId = fields.successorId;
  if (fields.requiredGapMinutes !== undefined) result.requiredGapMinutes = fields.requiredGapMinutes;
  if (fields.actualGapMinutes !== undefined) result.actualGapMinutes = fields.actualGapMinutes;
  if (fields.value !== undefined) result.value = fields.value;
  return result;
}

/** Code-unit comparison: deterministic everywhere, unlike `localeCompare`. */
export function compareText(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}

const CODE_ORDER = new Map<ScheduleViolationCode, number>(SCHEDULE_VIOLATION_CODES.map((code, index) => [code, index]));

export function compareViolations(left: ScheduleViolation, right: ScheduleViolation): number {
  return (
    (CODE_ORDER.get(left.code) ?? 0) - (CODE_ORDER.get(right.code) ?? 0) ||
    compareText(left.itemIds.join('\u0000'), right.itemIds.join('\u0000')) ||
    compareText(left.resourceId ?? '', right.resourceId ?? '') ||
    compareText((left.participantIds ?? []).join('\u0000'), (right.participantIds ?? []).join('\u0000')) ||
    compareText(left.value ?? '', right.value ?? '')
  );
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function describe(value: unknown): string {
  return typeof value === 'string' ? value : String(value);
}

function normalizeItem(item: ScheduledItem, findings: ScheduleViolation[]): NormalizedItem {
  const id = item.id;
  let resourceId: string | null = null;
  if (item.resourceId !== undefined && item.resourceId !== null) {
    if (isIdentifier(item.resourceId)) resourceId = item.resourceId;
    else findings.push(violation('INVALID_IDENTIFIER', `Item "${id}" names an invalid resource id`, { itemIds: [id], value: describe(item.resourceId) }));
  }

  let intervalState: IntervalState = 'NONE';
  let start = 0;
  let end = 0;
  if (item.interval !== undefined && item.interval !== null) {
    const parsedStart = typeof item.interval.start === 'string' ? parseInstant(item.interval.start) : null;
    const parsedEnd = typeof item.interval.end === 'string' ? parseInstant(item.interval.end) : null;
    if (parsedStart === null || parsedEnd === null) {
      intervalState = 'INVALID';
      const bad = parsedStart === null ? item.interval.start : item.interval.end;
      findings.push(violation('INVALID_TIMESTAMP', `Item "${id}" has a timestamp that is not an ISO-8601 instant with an explicit offset`, { itemIds: [id], value: describe(bad) }));
    } else if (parsedEnd <= parsedStart) {
      intervalState = 'INVALID';
      findings.push(violation('NON_POSITIVE_DURATION', `Item "${id}" ends at or before its start`, { itemIds: [id], value: `${item.interval.start}/${item.interval.end}` }));
    } else {
      intervalState = 'VALID';
      start = parsedStart;
      end = parsedEnd;
    }
  }

  const participants = new Set<string>();
  for (const participantId of item.participantIds ?? []) {
    if (isIdentifier(participantId)) participants.add(participantId);
    else findings.push(violation('INVALID_IDENTIFIER', `Item "${id}" lists an invalid participant id`, { itemIds: [id], value: describe(participantId) }));
  }

  return {
    id,
    resourceId,
    intervalState,
    start,
    end,
    participantIds: [...participants].sort(compareText),
    unresolved: item.hasUnresolvedParticipants === true,
    locked: item.locked === true,
  };
}

/** Groups items by id: unique ones are normalised, repeated ids are reported. */
export function indexItems(items: readonly ScheduledItem[], findings: ScheduleViolation[], label = '') {
  const grouped = new Map<string, ScheduledItem[]>();
  for (const item of items) {
    if (!isIdentifier(item.id)) {
      findings.push(violation('INVALID_IDENTIFIER', `An item${label} has an invalid id`, { value: describe(item.id) }));
      continue;
    }
    const list = grouped.get(item.id);
    if (list === undefined) grouped.set(item.id, [item]);
    else list.push(item);
  }
  const unique = new Map<string, ScheduledItem>();
  const duplicates = new Set<string>();
  for (const [id, list] of grouped) {
    if (list.length > 1) {
      duplicates.add(id);
      findings.push(violation('DUPLICATE_ITEM_ID', `${list.length} items${label} share the id "${id}"`, { itemIds: [id] }));
    } else {
      unique.set(id, list[0]!);
    }
  }
  return { unique, duplicates };
}

/** Parses windows; a malformed one is reported (never silently dropped) and left out. */
function normalizeWindows(windows: readonly TimeInterval[], findings: ScheduleViolation[], fields: { resourceId?: string }, what: string): NormalizedWindow[] {
  const parsed: NormalizedWindow[] = [];
  for (const window of windows) {
    const start = typeof window.start === 'string' ? parseInstant(window.start) : null;
    const end = typeof window.end === 'string' ? parseInstant(window.end) : null;
    const label = `${describe(window.start)}/${describe(window.end)}`;
    if (start === null || end === null) {
      findings.push(violation('INVALID_TIMESTAMP', `${what} has a timestamp that is not an ISO-8601 instant with an explicit offset`, { ...fields, value: label }));
    } else if (end <= start) {
      findings.push(violation('NON_POSITIVE_DURATION', `${what} ends at or before its start`, { ...fields, value: label }));
    } else {
      parsed.push({ start, end, label });
    }
  }
  return parsed.sort((left, right) => left.start - right.start || left.end - right.end);
}

function nonNegativeMinutes(value: number | undefined, findings: ScheduleViolation[], what: string, itemIds: readonly string[] = []): number {
  if (value === undefined) return 0;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    findings.push(violation('INVALID_CONSTRAINT', `${what} must be a finite number of minutes, zero or more`, { itemIds, value: describe(value) }));
    return 0;
  }
  return minutesToMs(value);
}

export function normalize(input: ScheduleValidationInput): NormalizedInput {
  const findings: ScheduleViolation[] = [];
  const { unique, duplicates } = indexItems(input.items, findings);
  const items = new Map<string, NormalizedItem>();
  for (const [id, item] of unique) items.set(id, normalizeItem(item, findings));

  const groupedResources = new Map<string, NormalizedResource[]>();
  for (const resource of input.resources) {
    if (!isIdentifier(resource.id)) {
      findings.push(violation('INVALID_IDENTIFIER', 'A resource has an invalid id', { value: describe(resource.id) }));
      continue;
    }
    const entry = {
      available: resource.available !== false,
      exclusive: resource.exclusive !== false,
      unavailable: normalizeWindows(resource.unavailableIntervals ?? [], findings, { resourceId: resource.id }, `An unavailable time of resource "${resource.id}"`),
    };
    const list = groupedResources.get(resource.id);
    if (list === undefined) groupedResources.set(resource.id, [entry]);
    else list.push(entry);
  }
  const resources = new Map<string, NormalizedResource>();
  for (const [id, list] of groupedResources) {
    if (list.length > 1) findings.push(violation('DUPLICATE_RESOURCE_ID', `${list.length} resources share the id "${id}"`, { resourceId: id }));
    // Conflicting duplicates resolve to the safer reading, whatever their order.
    resources.set(id, {
      available: list.every((entry) => entry.available),
      exclusive: list.some((entry) => entry.exclusive),
      unavailable: list.flatMap((entry) => entry.unavailable).sort((left, right) => left.start - right.start || left.end - right.end),
    });
  }

  const restMs = nonNegativeMinutes(input.constraints?.minimumRestMinutes, findings, 'The minimum rest');
  const changeoverMs = nonNegativeMinutes(input.constraints?.resourceChangeoverMinutes, findings, 'The resource changeover');
  const planningWindows = input.constraints?.planningWindows === undefined
    ? null
    : normalizeWindows(input.constraints.planningWindows, findings, {}, 'A planning window');

  const edges = new Map<string, { predecessorId: string; successorId: string; carriesParticipants: boolean; minimumGapMs: number }>();
  for (const dependency of input.dependencies ?? []) {
    const { predecessorId, successorId } = dependency;
    if (!isIdentifier(predecessorId) || !isIdentifier(successorId)) {
      findings.push(violation('INVALID_IDENTIFIER', 'A dependency names an invalid item id', { value: `${describe(predecessorId)} -> ${describe(successorId)}` }));
      continue;
    }
    // A dependency on a repeated id is already reported and cannot be resolved.
    if (duplicates.has(predecessorId) || duplicates.has(successorId)) continue;
    const missing = [predecessorId, successorId].filter((id) => !items.has(id));
    if (missing.length > 0) {
      findings.push(violation('UNKNOWN_DEPENDENCY_ITEM', `A dependency refers to unknown item(s) ${missing.map((id) => `"${id}"`).join(', ')}`, { itemIds: [predecessorId, successorId], predecessorId, successorId, value: missing.sort(compareText).join(',') }));
      continue;
    }
    if (predecessorId === successorId) {
      findings.push(violation('DEPENDENCY_CYCLE', `Item "${predecessorId}" depends on itself`, { itemIds: [predecessorId] }));
      continue;
    }
    const minimumGapMs = nonNegativeMinutes(dependency.minimumGapMinutes, findings, `The gap from "${predecessorId}" to "${successorId}"`, [predecessorId, successorId]);
    const key = `${predecessorId}\u0000${successorId}`;
    const existing = edges.get(key);
    // Repeated dependencies merge into the strictest one.
    edges.set(key, {
      predecessorId,
      successorId,
      carriesParticipants: (existing?.carriesParticipants ?? false) || dependency.carriesParticipants === true,
      minimumGapMs: Math.max(existing?.minimumGapMs ?? 0, minimumGapMs),
    });
  }
  const dependencies = [...edges.values()]
    .map((edge) => ({
      predecessorId: edge.predecessorId,
      successorId: edge.successorId,
      carriesParticipants: edge.carriesParticipants,
      gapMs: Math.max(edge.minimumGapMs, edge.carriesParticipants ? restMs : 0),
    }))
    .sort((left, right) => compareText(left.predecessorId, right.predecessorId) || compareText(left.successorId, right.successorId));

  return { items, duplicateItemIds: duplicates, resources, dependencies, restMs, changeoverMs, planningWindows, findings };
}
