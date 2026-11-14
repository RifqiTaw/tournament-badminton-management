import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import {
  courts,
  courtUnavailability,
  matches,
  scheduleRunAssignments,
  scheduleRuns,
  tournamentCategories,
  tournamentSessions,
  tournaments,
} from '../../src/schema.js';
import { connection, expectDatabaseError, insertBaseRecords, resetDatabase, type BaseRecords } from './support.js';

const CHECK = '23514';
const FOREIGN_KEY = '23503';

describe('scheduling foundation (migration 0016)', () => {
  let records: BaseRecords;
  let matchId: string;

  beforeEach(async () => {
    await resetDatabase();
    records = await insertBaseRecords();
    matchId = randomUUID();
    await connection.db.insert(matches).values({
      id: matchId, tournamentId: records.tournamentId, categoryId: records.categoryId, stageId: records.stageId, groupId: records.groupId,
      roundNumber: 1, roundLabel: 'Putaran 1', matchNumber: 1, homeTeamId: records.homeTeamId, awayTeamId: records.awayTeamId, scoringRulesSnapshot: {},
    });
  });
  afterAll(() => connection.client.end());

  async function draftRun(tournamentId = records.tournamentId) {
    const id = randomUUID();
    await connection.db.insert(scheduleRuns).values({ id, tournamentId, solver: 'test@1', seed: 7, parameters: {}, inputHash: 'hash', baseScheduleRevision: 0, metrics: {}, violations: [] });
    return id;
  }

  it('gives new tournaments 20 minutes of rest, no buffer and revision 0, and bounds the settings', async () => {
    const [row] = await connection.db.select().from(tournaments).where(eq(tournaments.id, records.tournamentId));
    expect(row).toMatchObject({ minRestMinutes: 20, scheduleBufferMinutes: 0, scheduleRevision: 0 });
    await expectDatabaseError(connection.db.update(tournaments).set({ minRestMinutes: -1 }).where(eq(tournaments.id, records.tournamentId)), CHECK);
    await expectDatabaseError(connection.db.update(tournaments).set({ scheduleBufferMinutes: 601 }).where(eq(tournaments.id, records.tournamentId)), CHECK);
    await expectDatabaseError(connection.db.update(tournamentCategories).set({ matchDurationMinutes: 4 }).where(eq(tournamentCategories.id, records.categoryId)), CHECK);
    await expectDatabaseError(connection.db.update(matches).set({ plannedDurationMinutes: 0 }).where(eq(matches.id, matchId)), CHECK);
  });

  it('keeps sessions and court closures well-formed and inside one tournament', async () => {
    const window = { startsAt: '2026-11-04T02:00:00Z', endsAt: '2026-11-04T01:00:00Z' };
    await expectDatabaseError(connection.db.insert(tournamentSessions).values({ id: randomUUID(), tournamentId: records.tournamentId, label: 'Pagi', ...window }), CHECK);
    await expectDatabaseError(connection.db.insert(courtUnavailability).values({ id: randomUUID(), tournamentId: records.tournamentId, courtId: records.courtId, reason: 'Perbaikan', ...window }), CHECK);
    // A court of this tournament cannot be closed under another tournament's name.
    await expectDatabaseError(connection.db.insert(courtUnavailability).values({ id: randomUUID(), tournamentId: records.otherTournamentId, courtId: records.courtId, reason: 'Perbaikan', startsAt: '2026-11-04T01:00:00Z', endsAt: '2026-11-04T02:00:00Z' }), FOREIGN_KEY);
  });

  it('keeps every run assignment in its run\'s tournament', async () => {
    const runId = await draftRun();
    const otherCourt = randomUUID();
    await connection.db.insert(courts).values({ id: otherCourt, tournamentId: records.otherTournamentId, name: 'Other court' });
    await expectDatabaseError(connection.db.insert(scheduleRunAssignments).values({ id: randomUUID(), runId, tournamentId: records.tournamentId, matchId, courtId: otherCourt, scheduledAt: '2026-11-04T02:00:00Z', plannedDurationMinutes: 30 }), FOREIGN_KEY);
    await expectDatabaseError(connection.db.insert(scheduleRunAssignments).values({ id: randomUUID(), runId, tournamentId: records.otherTournamentId, matchId }), FOREIGN_KEY);
    // A half booking (a court without a time) is not a placement.
    await expectDatabaseError(connection.db.insert(scheduleRunAssignments).values({ id: randomUUID(), runId, tournamentId: records.tournamentId, matchId, courtId: records.courtId }), CHECK);
    await connection.db.insert(scheduleRunAssignments).values({ id: randomUUID(), runId, tournamentId: records.tournamentId, matchId, courtId: records.courtId, scheduledAt: '2026-11-04T02:00:00Z', plannedDurationMinutes: 30 });
  });

  it('decides a run exactly once, and freezes it and its assignments afterwards', async () => {
    const runId = await draftRun();
    await connection.db.insert(scheduleRunAssignments).values({ id: randomUUID(), runId, tournamentId: records.tournamentId, matchId });
    // Status and timestamps move together.
    await expectDatabaseError(connection.db.update(scheduleRuns).set({ status: 'APPLIED' }).where(eq(scheduleRuns.id, runId)), CHECK);
    // A draft keeps the inputs it was planned from.
    await expectDatabaseError(connection.db.update(scheduleRuns).set({ seed: 8 }).where(eq(scheduleRuns.id, runId)), CHECK);
    await connection.db.update(scheduleRuns).set({ status: 'APPLIED', appliedAt: '2026-11-04T03:00:00Z' }).where(eq(scheduleRuns.id, runId));

    await expectDatabaseError(connection.db.update(scheduleRuns).set({ status: 'DISCARDED', appliedAt: null, discardedAt: '2026-11-04T04:00:00Z' }).where(eq(scheduleRuns.id, runId)), CHECK);
    await expectDatabaseError(connection.db.update(scheduleRuns).set({ metrics: { changed: true } }).where(eq(scheduleRuns.id, runId)), CHECK);
    await expectDatabaseError(connection.db.insert(scheduleRunAssignments).values({ id: randomUUID(), runId, tournamentId: records.tournamentId, matchId: randomUUID() }), CHECK);
    await expectDatabaseError(connection.db.delete(scheduleRunAssignments).where(eq(scheduleRunAssignments.runId, runId)), CHECK);
    await expectDatabaseError(connection.db.delete(scheduleRuns).where(eq(scheduleRuns.id, runId)), CHECK);

    // A draft may be thrown away outright; the tournament's own deletion still cascades everything.
    const draft = await draftRun();
    await connection.db.delete(scheduleRuns).where(eq(scheduleRuns.id, draft));
    await connection.db.delete(tournaments).where(eq(tournaments.id, records.tournamentId));
    expect(await connection.db.select().from(scheduleRuns)).toEqual([]);
    expect(await connection.db.select().from(scheduleRunAssignments)).toEqual([]);
  });

  it('keeps a draft run out of the matches it plans', async () => {
    const runId = await draftRun();
    await connection.db.insert(scheduleRunAssignments).values({ id: randomUUID(), runId, tournamentId: records.tournamentId, matchId, courtId: records.courtId, scheduledAt: '2026-11-04T02:00:00Z', plannedDurationMinutes: 30 });
    const [row] = await connection.db.select().from(matches).where(eq(matches.id, matchId));
    expect(row).toMatchObject({ courtId: null, scheduledAt: null, plannedDurationMinutes: null, revision: 0 });
  });
});
