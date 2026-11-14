import { describe, expect, it } from 'vitest';

import {
  adminMatchDetailSchema,
  autoScheduleRequestSchema,
  createCourtUnavailabilityRequestSchema,
  createTournamentSessionRequestSchema,
  generatedScheduleRunMetricsSchema,
  applyScheduleRunRequestSchema,
  discardScheduleRunRequestSchema,
  generateScheduleRunRequestSchema,
  scheduleRunFixtureClassificationSchema,
  scheduleRunFindingSchema,
  httpStatusFor,
  scheduleMatchRequestSchema,
  scheduleRevisionGuardSchema,
  scheduleRunSchema,
  updateCategoryRequestSchema,
  updateSchedulingSettingsRequestSchema,
  updateTournamentSessionRequestSchema,
} from '../src/index.js';

const START = '2026-11-04T01:00:00.000Z';
const END = '2026-11-04T05:00:00.000Z';

describe('scheduling contracts (Phase S2)', () => {
  it('bounds rest and buffer like the database, and needs at least one of them', () => {
    expect(updateSchedulingSettingsRequestSchema.safeParse({ minRestMinutes: 20, bufferMinutes: 0 }).success).toBe(true);
    expect(updateSchedulingSettingsRequestSchema.safeParse({ minRestMinutes: 601 }).success).toBe(false);
    expect(updateSchedulingSettingsRequestSchema.safeParse({ bufferMinutes: -1 }).success).toBe(false);
    expect(updateSchedulingSettingsRequestSchema.safeParse({ expectedScheduleRevision: 3 }).success).toBe(false);
  });

  it('requires a window to end after it starts, with explicit offsets', () => {
    expect(createTournamentSessionRequestSchema.safeParse({ label: 'Pagi', startsAt: START, endsAt: END }).success).toBe(true);
    expect(createTournamentSessionRequestSchema.safeParse({ label: 'Pagi', startsAt: END, endsAt: START }).success).toBe(false);
    expect(createTournamentSessionRequestSchema.safeParse({ label: 'Pagi', startsAt: '2026-11-04T01:00:00', endsAt: END }).success).toBe(false);
    expect(createCourtUnavailabilityRequestSchema.safeParse({ startsAt: START, endsAt: START, reason: 'Perbaikan' }).success).toBe(false);
    expect(createCourtUnavailabilityRequestSchema.safeParse({ startsAt: START, endsAt: END, reason: '' }).success).toBe(false);
    expect(updateTournamentSessionRequestSchema.safeParse({ endsAt: END }).success).toBe(true);
    expect(updateTournamentSessionRequestSchema.safeParse({}).success).toBe(false);
  });

  it('accepts an omitted body for deletes and locks', () => {
    expect(scheduleRevisionGuardSchema.parse(undefined)).toEqual({});
    expect(scheduleRevisionGuardSchema.parse({ expectedScheduleRevision: 4 })).toEqual({ expectedScheduleRevision: 4 });
    expect(scheduleRevisionGuardSchema.safeParse({ expectedScheduleRevision: -1 }).success).toBe(false);
  });

  it('keeps booking requests backward compatible, with an optional revision guard', () => {
    expect(scheduleMatchRequestSchema.safeParse({ scheduledAt: START }).success).toBe(true);
    expect(scheduleMatchRequestSchema.safeParse({ courtId: null, expectedScheduleRevision: 2 }).success).toBe(true);
    // A revision alone books nothing.
    expect(scheduleMatchRequestSchema.safeParse({ expectedScheduleRevision: 2 }).success).toBe(false);
    expect(autoScheduleRequestSchema.safeParse({ startAt: START, matchDurationMinutes: 30, courtIds: ['01a1c5d8-a472-75c8-8aec-644387c226bd'], expectedScheduleRevision: 0 }).success).toBe(true);
  });

  it('lets a category clear its duration back to the tournament\'s', () => {
    expect(updateCategoryRequestSchema.safeParse({ matchDurationMinutes: null }).success).toBe(true);
    expect(updateCategoryRequestSchema.safeParse({ matchDurationMinutes: 4 }).success).toBe(false);
  });

  it('reads admin match details from clients that predate the scheduling fields', () => {
    const base = adminMatchDetailSchema.shape;
    expect(base.plannedDurationMinutes.safeParse(undefined).success).toBe(true);
    expect(base.scheduleLockedAt.safeParse(null).success).toBe(true);
  });

  it('describes a schedule run with its assignments and a staleness flag', () => {
    const parsed = scheduleRunSchema.safeParse({
      id: '01a1c5d8-a472-75c8-8aec-644387c226bd', tournamentId: '01a1c5d8-a472-75c8-8aec-644387c226be', status: 'DRAFT', solver: 'greedy@1', seed: 1,
      parameters: {}, inputHash: 'abc', baseScheduleRevision: 3, metrics: {}, violations: [], createdBy: null, createdAt: START,
      appliedAt: null, appliedBy: null, discardedAt: null, current: true,
      assignments: [{ matchId: '01a1c5d8-a472-75c8-8aec-644387c226bf', courtId: null, scheduledAt: null, plannedDurationMinutes: null, locked: false }],
    });
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
    expect(scheduleRunSchema.shape.status.safeParse('PUBLISHED').success).toBe(false);
  });

  it('maps the scheduling error codes to 409', () => {
    expect(httpStatusFor('SCHEDULE_CONFLICT')).toBe(409);
    expect(httpStatusFor('SCHEDULE_LOCKED')).toBe(409);
  });
});

describe('draft run generation contracts (Phase S3)', () => {
  it('accepts an empty request (all defaults) and a fully specified one', () => {
    expect(generateScheduleRunRequestSchema.parse({})).toEqual({});
    const full = {
      seed: 4_294_967_295,
      startAt: START,
      endAt: END,
      categoryIds: ['7c9e6679-7425-40de-944b-e07fc1f90ae7'],
      courtIds: ['9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d'],
      keepExistingBookings: true,
      provisionalParticipants: 'IGNORE',
      granularityMinutes: 15,
      maxIterations: 0,
      weights: { makespan: 0, participantWait: 1000 },
      expectedScheduleRevision: 3,
    };
    expect(generateScheduleRunRequestSchema.parse(full)).toEqual(full);
  });

  it('refuses budgets, seeds, weights and windows outside their bounds', () => {
    for (const body of [
      { seed: -1 },
      { seed: 4_294_967_296 },
      { seed: 1.5 },
      { maxIterations: 3001 },
      { granularityMinutes: 0 },
      { weights: { makespan: -1 } },
      { weights: { unknown: 1 } },
      { startAt: END, endAt: START },
      { categoryIds: [] },
      { provisionalParticipants: 'MAYBE' },
    ]) {
      expect(generateScheduleRunRequestSchema.safeParse(body).success, JSON.stringify(body)).toBe(false);
    }
  });

  it('describes a generated run\'s metrics and findings', () => {
    const quality = {
      placeableItems: 2, placedItems: 1, unscheduledItems: 1, fixedItems: 0, lastEnd: END, makespanMinutes: 30,
      resourceIdleMinutes: 0, participantWaitMinutes: 0, utilizationImbalanceMinutes: 0, latenessMinutes: 0, changedAssignments: 1, softCost: 300,
    };
    expect(generatedScheduleRunMetricsSchema.safeParse({
      status: 'PARTIAL', valid: true, optimality: 'NOT_PROVEN', inputFingerprint: '0123456789abcdef', participantCoverage: 'COMPLETE',
      quality: { greedy: quality, final: quality, softCostImprovement: 0, placedImprovement: 0 },
      capacity: { demandMinutes: 60, supplyMinutes: 240, insufficient: false },
      statistics: { iterations: 0 },
      unscheduled: [{ matchId: '7c9e6679-7425-40de-944b-e07fc1f90ae7', matchNumber: 4, categoryCode: 'MS', reasons: [{ code: 'DURATION_EXCEEDS_WINDOWS', certainty: 'PROVEN', message: 'x' }] }],
    }).success).toBe(true);
    // A heuristic search never claims optimality.
    expect(generatedScheduleRunMetricsSchema.shape.optimality.safeParse('OPTIMAL').success).toBe(false);
    expect(scheduleRunFindingSchema.safeParse({ severity: 'BASELINE', code: 'PARTICIPANT_REST', message: 'x', matchIds: [] }).success).toBe(true);
    expect(scheduleRunFindingSchema.safeParse({ severity: 'INFO', code: 'X', message: 'x', matchIds: [] }).success).toBe(false);
  });
});

describe('schedule run review and apply contracts (Phase S4)', () => {
  it('requires the reviewed revision to apply, and accepts an acknowledgement', () => {
    expect(applyScheduleRunRequestSchema.safeParse({}).success).toBe(false);
    expect(applyScheduleRunRequestSchema.parse({ expectedScheduleRevision: 4 })).toEqual({ expectedScheduleRevision: 4 });
    expect(applyScheduleRunRequestSchema.parse({ expectedScheduleRevision: 4, acknowledgeWarnings: true })).toMatchObject({ acknowledgeWarnings: true });
    expect(applyScheduleRunRequestSchema.safeParse({ expectedScheduleRevision: 4, partial: true }).success).toBe(false);
    expect(discardScheduleRunRequestSchema.parse(undefined)).toEqual({});
    expect(discardScheduleRunRequestSchema.safeParse({ force: true }).success).toBe(false);
  });

  it('classifies fixtures six ways and maps the run errors to 409', () => {
    expect(scheduleRunFixtureClassificationSchema.options).toEqual(['NEWLY_SCHEDULED', 'RESCHEDULED', 'UNCHANGED', 'PRESERVED_LOCKED', 'UNSCHEDULED', 'CONFLICTED']);
    for (const code of ['SCHEDULE_RUN_APPLIED', 'SCHEDULE_RUN_DISCARDED', 'SCHEDULE_RUN_PARTIAL', 'SCHEDULE_RUN_STALE', 'SCHEDULE_RUN_NEEDS_CONFIRMATION'] as const) {
      expect(httpStatusFor(code)).toBe(409);
    }
  });
});
