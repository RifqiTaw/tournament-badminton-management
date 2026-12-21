import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { loadRelay, writeRelay } from '../../src/repositories/relay-repository.js';
import { matches, matchSets, players, relaySegments, relayStates, teamRosterMembers, tournamentCategories } from '../../src/schema.js';
import { connection, expectDatabaseError, insertBaseRecords, resetDatabase } from './support.js';

beforeEach(resetDatabase);
afterAll(() => connection.client.end());

async function fixture() {
  const base = await insertBaseRecords();
  await connection.db.update(tournamentCategories).set({ competitionMode: 'TEAM', teamMatchFormat: 'RELAY', rosterSize: 3, relayCheckpoints: [2, 4] }).where(eq(tournamentCategories.id, base.categoryId));
  const home = [randomUUID(), randomUUID(), randomUUID()];
  const away = [randomUUID(), randomUUID(), randomUUID()];
  for (const [teamId, roster] of [[base.homeTeamId, home], [base.awayTeamId, away]] as const) {
    for (const [index, id] of roster.entries()) {
      await connection.db.insert(players).values({ id, originCommunityId: base.communityId, fullName: id });
      await connection.db.insert(teamRosterMembers).values({ id: randomUUID(), teamId, categoryId: base.categoryId, playerId: id, position: index + 1 });
    }
  }
  const id = randomUUID();
  await connection.db.insert(matches).values({ id, tournamentId: base.tournamentId, categoryId: base.categoryId, stageId: base.stageId, groupId: base.groupId, roundNumber: 1, roundLabel: 'Relay', matchNumber: 1, homeTeamId: base.homeTeamId, awayTeamId: base.awayTeamId, scoringRulesSnapshot: {} });
  return { ...base, id, home, away, start: { type: 'START_SEGMENT' as const, homeLineup: home.slice(0, 2), awayLineup: away.slice(0, 2) } };
}

describe('relay persistence', () => {
  it('round-trips cumulative segments with one match and no sets; freezes checkpoints', async () => {
    const f = await fixture();
    await writeRelay(connection.db, f.id, 0, null);
    await connection.db.update(tournamentCategories).set({ relayCheckpoints: [10, 20, 30] }).where(eq(tournamentCategories.id, f.categoryId));
    await writeRelay(connection.db, f.id, 1, f.start);
    await writeRelay(connection.db, f.id, 2, { type: 'CORRECT_SCORE', segmentNumber: 1, homeScore: 2, awayScore: 1 });
    await writeRelay(connection.db, f.id, 3, f.start);
    const saved = await writeRelay(connection.db, f.id, 4, { type: 'CORRECT_SCORE', segmentNumber: 2, homeScore: 3, awayScore: 4 });
    expect(await loadRelay(connection.db, f.id)).toEqual(saved);
    expect(saved.state).toMatchObject({ configuration: { checkpoints: [2, 4] }, winner: 'AWAY', status: 'COMPLETED' });
    expect(await connection.db.select().from(matches)).toHaveLength(1);
    expect(await connection.db.select().from(matchSets)).toHaveLength(0);
    expect((await connection.db.select().from(matches))[0]).toMatchObject({ revision: 5, winnerTeamId: f.awayTeamId, homeSetsWon: 0, awaySetsWon: 0 });
    await writeRelay(connection.db, f.id, 5, { type: 'CORRECT_SCORE', segmentNumber: 2, homeScore: 3, awayScore: 3 });
    expect((await connection.db.select().from(matches))[0]).toMatchObject({ completedAt: null, winnerTeamId: null, resultType: null });
  });
  it('serializes competing writes and rolls back invalid commands without revision changes', async () => {
    const f = await fixture();
    await writeRelay(connection.db, f.id, 0, null);
    await writeRelay(connection.db, f.id, 1, f.start);
    const writes = await Promise.allSettled([
      writeRelay(connection.db, f.id, 2, { type: 'POINT', side: 'HOME' }),
      writeRelay(connection.db, f.id, 2, { type: 'POINT', side: 'AWAY' }),
    ]);
    expect(writes.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(writes.filter((result) => result.status === 'rejected')).toHaveLength(1);
    const before = await loadRelay(connection.db, f.id);
    await expect(writeRelay(connection.db, f.id, 3, f.start)).rejects.toThrow();
    expect(await loadRelay(connection.db, f.id)).toEqual(before);
  });
  it('persists walkover and refuses terminal scoring', async () => {
    const f = await fixture();
    await writeRelay(connection.db, f.id, 0, null);
    const saved = await writeRelay(connection.db, f.id, 1, { type: 'WALKOVER', side: 'HOME' });
    expect(await loadRelay(connection.db, f.id)).toEqual(saved);
    expect((await connection.db.select().from(matches))[0]).toMatchObject({ walkoverAgainstTeamId: f.homeTeamId, winnerTeamId: f.awayTeamId, startedAt: null });
    await expect(writeRelay(connection.db, f.id, 2, f.start)).rejects.toThrow();
  });
  it('rejects outsiders and persists retirement scores', async () => {
    const f = await fixture();
    await writeRelay(connection.db, f.id, 0, null);
    await expect(writeRelay(connection.db, f.id, 1, { ...f.start, homeLineup: [f.home[0]!, f.away[0]!] })).rejects.toThrow();
    await writeRelay(connection.db, f.id, 1, f.start);
    await writeRelay(connection.db, f.id, 2, { type: 'POINT', side: 'HOME' });
    const saved = await writeRelay(connection.db, f.id, 3, { type: 'RETIRE', side: 'AWAY' });
    expect(await loadRelay(connection.db, f.id)).toEqual(saved);
    expect(saved.state.segments[0]).toMatchObject({ homeScore: 1, awayScore: 0 });
    expect((await connection.db.select().from(matches))[0]).toMatchObject({ retiredTeamId: f.awayTeamId, winnerTeamId: f.homeTeamId });
  });
  it('enforces configuration, snapshot immutability, lineups, uniqueness, FKs and cascade', async () => {
    const f = await fixture();
    for (const checkpoints of [[], [0], [2, 2], [3, 2]]) {
      await expectDatabaseError(connection.db.update(tournamentCategories).set({ relayCheckpoints: checkpoints }).where(eq(tournamentCategories.id, f.categoryId)), '23514');
      await expectDatabaseError(connection.db.insert(relayStates).values({ matchId: f.id, checkpoints }), '23514');
    }
    await expectDatabaseError(connection.db.update(tournamentCategories).set({ relayCheckpoints: [2] }).where(eq(tournamentCategories.id, f.otherCategoryId)), '23514');
    await writeRelay(connection.db, f.id, 0, null);
    await expectDatabaseError(connection.db.update(relayStates).set({ checkpoints: [3] }).where(eq(relayStates.matchId, f.id)), '23514');
    const segment = { id: randomUUID(), matchId: f.id, segmentNumber: 1, homeLineup: f.home.slice(0, 2), awayLineup: f.away.slice(0, 2), homeScore: 1, awayScore: 0 };
    await expectDatabaseError(connection.db.insert(relaySegments).values({ ...segment, homeLineup: [f.home[0]!, f.home[0]!] }), '23514');
    await expectDatabaseError(connection.db.insert(relaySegments).values({ ...segment, homeScore: -1 }), '23514');
    await expectDatabaseError(connection.db.insert(relaySegments).values({ ...segment, matchId: randomUUID() }), '23503');
    await connection.db.insert(relaySegments).values(segment);
    await expectDatabaseError(connection.db.insert(relaySegments).values({ ...segment, id: randomUUID() }), '23505');
    await connection.db.delete(matches).where(eq(matches.id, f.id));
    expect(await connection.db.select().from(relayStates)).toHaveLength(0);
    expect(await connection.db.select().from(relaySegments)).toHaveLength(0);
  });
  it('stores a three-a-side segment after a doubles one, and keeps its kind in the frozen snapshot', async () => {
    const f = await fixture();
    const segments = [{ discipline: 'DOUBLES' }, { discipline: 'TRIPLES' }];
    await connection.db.update(tournamentCategories).set({ relaySegments: segments }).where(eq(tournamentCategories.id, f.categoryId));
    await writeRelay(connection.db, f.id, 0, null);
    await writeRelay(connection.db, f.id, 1, f.start);
    await writeRelay(connection.db, f.id, 2, { type: 'CORRECT_SCORE', segmentNumber: 1, homeScore: 2, awayScore: 1 });
    // A pair is not enough for the last segment; the whole squad of three is.
    await expect(writeRelay(connection.db, f.id, 3, f.start)).rejects.toThrow();
    await writeRelay(connection.db, f.id, 3, { type: 'START_SEGMENT', homeLineup: f.home, awayLineup: f.away });
    // Changing the category afterwards does not touch a fixture that already exists.
    await connection.db.update(tournamentCategories).set({ relaySegments: null }).where(eq(tournamentCategories.id, f.categoryId));
    const saved = await writeRelay(connection.db, f.id, 4, { type: 'CORRECT_SCORE', segmentNumber: 2, homeScore: 4, awayScore: 3 });
    expect(saved.state).toMatchObject({ status: 'COMPLETED', winner: 'HOME', configuration: { segments } });
    expect(saved.state.segments[1]).toMatchObject({ homeLineup: f.home, awayLineup: f.away });
    expect(await loadRelay(connection.db, f.id)).toEqual(saved);
  });
  it('lets a segment lineup hold up to three distinct players, never four, a repeat or a player on both sides', async () => {
    const f = await fixture();
    await writeRelay(connection.db, f.id, 0, null);
    const segment = { id: randomUUID(), matchId: f.id, segmentNumber: 1, homeLineup: f.home, awayLineup: f.away, homeScore: 1, awayScore: 0 };
    const [h1, h2, h3] = f.home as [string, string, string];
    await expectDatabaseError(connection.db.insert(relaySegments).values({ ...segment, homeLineup: [h1, h2, h1] }), '23514');
    await expectDatabaseError(connection.db.insert(relaySegments).values({ ...segment, homeLineup: [h1, h2, h2] }), '23514');
    await expectDatabaseError(connection.db.insert(relaySegments).values({ ...segment, homeLineup: [h1, h2, h3, randomUUID()], awayLineup: [...f.away, randomUUID()] }), '23514');
    await expectDatabaseError(connection.db.insert(relaySegments).values({ ...segment, awayLineup: [f.away[0]!, f.away[1]!, h3] }), '23514');
    await expectDatabaseError(connection.db.insert(relaySegments).values({ ...segment, awayLineup: f.away.slice(0, 2) }), '23514');
    await connection.db.insert(relaySegments).values(segment);
    expect(await connection.db.select().from(relaySegments)).toHaveLength(1);
  });
  it('rejects MatchSets for relay and relay state on a normal fixture', async () => {
    const f = await fixture();
    await expectDatabaseError(connection.db.insert(matchSets).values({ id: randomUUID(), matchId: f.id, setNumber: 1 }), '23514');
    await connection.db.update(tournamentCategories).set({ teamMatchFormat: 'NORMAL', relayCheckpoints: null }).where(eq(tournamentCategories.id, f.categoryId));
    await expectDatabaseError(connection.db.insert(relayStates).values({ matchId: f.id, checkpoints: [2] }), '23514');
    await expect(writeRelay(connection.db, f.id, 0, null)).rejects.toThrow();
  });
});
