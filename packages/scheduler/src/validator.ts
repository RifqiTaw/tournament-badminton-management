import {
  checkCycles,
  checkDependencies,
  checkParticipants,
  checkPlanningWindows,
  checkPotentialConflicts,
  checkResourceOverlap,
  checkResourceValidity,
  checkResourceWindows,
} from './constraints.js';
import { parseInstant } from './instant.js';
import { compareText, compareViolations, indexItems, normalize, violation, type NormalizedInput } from './model.js';
import type {
  ScheduleChangeValidationInput,
  ScheduleValidationInput,
  ScheduleValidationResult,
  ScheduleViolation,
  ScheduleViolationCode,
  ScheduledItem,
} from './types.js';

function findingsOf(normalized: NormalizedInput): ScheduleViolation[] {
  return [
    ...normalized.findings,
    ...checkCycles(normalized),
    ...checkResourceValidity(normalized),
    ...checkPlanningWindows(normalized),
    ...checkResourceWindows(normalized),
    ...checkResourceOverlap(normalized),
    ...checkParticipants(normalized),
    ...checkDependencies(normalized),
    ...checkPotentialConflicts(normalized),
  ];
}

function result(normalized: NormalizedInput, findings: readonly ScheduleViolation[]): ScheduleValidationResult {
  const sorted = [...findings].sort(compareViolations);
  const violations = sorted.filter((finding) => finding.severity === 'ERROR');
  const unresolvedItemIds = [...normalized.items.values()]
    .filter((item) => item.unresolved && item.intervalState === 'VALID')
    .map((item) => item.id)
    .sort(compareText);
  return {
    valid: violations.length === 0,
    violations,
    warnings: sorted.filter((finding) => finding.severity === 'WARNING'),
    participantCoverage: unresolvedItemIds.length === 0 ? 'COMPLETE' : 'PARTIAL',
    unresolvedItemIds,
  };
}

/**
 * Validates a whole schedule against every hard constraint. Pure and deterministic:
 * the same input, in any order, gives the same result.
 */
export function validateSchedule(input: ScheduleValidationInput): ScheduleValidationResult {
  const normalized = normalize(input);
  return result(normalized, findingsOf(normalized));
}

/** Problems with the input as a whole: reported whatever changed. */
const STRUCTURAL: ReadonlySet<ScheduleViolationCode> = new Set([
  'INVALID_IDENTIFIER',
  'DUPLICATE_ITEM_ID',
  'DUPLICATE_RESOURCE_ID',
  'INVALID_CONSTRAINT',
  'UNKNOWN_DEPENDENCY_ITEM',
  'DEPENDENCY_CYCLE',
]);

/** Reported only for an item whose resource itself changed. */
const RESOURCE_VALIDITY: ReadonlySet<ScheduleViolationCode> = new Set(['UNKNOWN_RESOURCE', 'RESOURCE_UNAVAILABLE']);

function assignmentKey(item: ScheduledItem): string {
  const resource = item.resourceId ?? '';
  if (item.interval === undefined || item.interval === null) return `${resource}|`;
  const start = typeof item.interval.start === 'string' ? parseInstant(item.interval.start) : null;
  const end = typeof item.interval.end === 'string' ? parseInstant(item.interval.end) : null;
  // Equal instants written differently ("Z" vs "+00:00") are the same assignment.
  const time = start !== null && end !== null ? `${start}/${end}` : `${String(item.interval.start)}/${String(item.interval.end)}`;
  return `${resource}|${time}`;
}

/**
 * Validates a proposed change to an existing schedule. Every item in `items` is the
 * proposal; `baseline` is the schedule as it stands.
 *
 * - A locked item (in either) whose resource or interval changes, or a locked baseline
 *   item missing from the proposal, is `LOCKED_ITEM_CHANGED`.
 * - Constraint violations are reported only when they involve a changed item, so a
 *   problem already present in the baseline does not block an unrelated change.
 * - An unknown or unavailable resource is reported only for an item whose resource
 *   itself changed: moving the time of an item on a resource that has since closed
 *   is not a new booking of that resource.
 * - Input problems with the whole input (duplicate ids, cycles, unknown dependency
 *   items, invalid constraints) are always reported.
 */
export function validateScheduleChange(input: ScheduleChangeValidationInput): ScheduleValidationResult {
  const normalized = normalize(input);
  const baselineFindings: ScheduleViolation[] = [];
  const baseline = indexItems(input.baseline, baselineFindings, ' in the baseline');

  const changed = new Set<string>();
  const resourceChanged = new Set<string>();
  const lockFindings: ScheduleViolation[] = [];
  for (const item of input.items) {
    if (!normalized.items.has(item.id)) continue;
    const before = baseline.duplicates.has(item.id) ? undefined : baseline.unique.get(item.id);
    if (before !== undefined && assignmentKey(before) === assignmentKey(item)) continue;
    changed.add(item.id);
    if (before === undefined || (before.resourceId ?? null) !== (item.resourceId ?? null)) resourceChanged.add(item.id);
    if (item.locked === true || before?.locked === true) {
      lockFindings.push(violation('LOCKED_ITEM_CHANGED', `Locked item "${item.id}" may not change its resource or interval`, { itemIds: [item.id] }));
    }
  }
  for (const [id, before] of baseline.unique) {
    if (before.locked === true && !input.items.some((item) => item.id === id)) {
      lockFindings.push(violation('LOCKED_ITEM_CHANGED', `Locked item "${id}" is missing from the proposal`, { itemIds: [id], value: 'removed' }));
    }
  }

  const relevant = findingsOf(normalized).filter((finding) => {
    if (STRUCTURAL.has(finding.code) || finding.itemIds.length === 0) return true;
    if (RESOURCE_VALIDITY.has(finding.code)) return finding.itemIds.some((id) => resourceChanged.has(id));
    return finding.itemIds.some((id) => changed.has(id));
  });
  return result(normalized, [...baselineFindings, ...lockFindings, ...relevant]);
}
