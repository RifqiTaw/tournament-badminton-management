import { randomUUID } from 'node:crypto';

import {
  bracketRounds,
  bracketSlots,
  brackets,
  courts,
  createDatabase,
  groupMemberships,
  groups,
  matches,
  matchSets,
  refreshSessions,
  stages,
  teams,
  testDatabaseUrl,
  tournamentCategories,
  tournamentConfigurations,
  tournaments,
  users,
} from '@tournament/database';
import { DEFAULT_EXAMPLE_CONFIGURATION } from '@tournament/domain';
import argon2 from 'argon2';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.js';
import { createApplicationContext } from '../../src/application/context.js';
import type { ApiConfig } from '../../src/config.js';

const connection = createDatabase(testDatabaseUrl());
const config: ApiConfig = {
  NODE_ENV: 'test',
  HOST: '127.0.0.1',
  PORT: 3001,
  DATABASE_URL: testDatabaseUrl(),
  JWT_SECRET: 'test-secret-that-is-longer-than-thirty-two-characters',
  ACCESS_TOKEN_TTL_SECONDS: 900,
  REFRESH_TOKEN_TTL_SECONDS: 3600,
  CORS_ORIGIN: 'http://localhost:3000',
  SOCKET_PATH: '/socket.io',
  COOKIE_SECURE: false,
};
let app = createApp(createApplicationContext(config, connection.db, connection));

async function resetDatabase(): Promise<void> {
  await connection.db.execute(sql`
    truncate table
      idempotency_records, refresh_sessions, audit_log, scorer_assignments,
      tie_break_decisions, standings_snapshots, match_sets, matches,
      bracket_slots, bracket_rounds, brackets, group_memberships, groups,
      stages, team_members, registrations, teams, players,
      tournament_configurations, tournament_categories, courts, tournaments, users
    restart identity cascade
  `);
}

async function seedUser(role: 'ADMIN' | 'SCORER', email: string, password = 'correct horse battery staple') {
  const id = randomUUID();
  await connection.db.insert(users).values({
    id,
    email,
    passwordHash: await argon2.hash(password, { type: argon2.argon2id }),
    fullName: `${role} User`,
    role,
  });
  return { id, email, password };
}

async function login(email: string, password: string) {
  const response = await request(app).post('/api/v1/auth/login').send({ email, password });
  expect(response.status).toBe(200);
  return { token: response.body.data.accessToken as string, cookie: response.headers['set-cookie'] as unknown as string[] };
}

function bearer(token: string) {
  return { Authorization: `Bearer ${token}` };
}

function twoTeamConfiguration() {
  return {
    ...DEFAULT_EXAMPLE_CONFIGURATION,
    groupStage: {
      ...DEFAULT_EXAMPLE_CONFIGURATION.groupStage,
      groupCount: 1,
      teamsPerGroup: 2,
      groupSizePolicy: 'STRICT' as const,
    },
    qualification: {
      ...DEFAULT_EXAMPLE_CONFIGURATION.qualification,
      topNPerGroup: 1,
      includeBestThirds: false,
      bestThirdCount: 0,
    },
  };
}

beforeEach(async () => {
  await resetDatabase();
  app = createApp(createApplicationContext(config, connection.db, connection));
});
afterAll(() => connection.client.end());

describe('authentication and authorization', () => {
  it('rotates refresh sessions and denies scorer access to admin routes', async () => {
    const admin = await seedUser('ADMIN', 'admin@example.test');
    const scorer = await seedUser('SCORER', 'scorer@example.test');
    const adminLogin = await login(admin.email, admin.password);
    const scorerLogin = await login(scorer.email, scorer.password);

    const forbidden = await request(app).get('/api/v1/admin/tournaments').set(bearer(scorerLogin.token));
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.error.code).toBe('FORBIDDEN');

    const refreshed = await request(app).post('/api/v1/auth/refresh').set('Cookie', adminLogin.cookie);
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.data.accessToken).toEqual(expect.any(String));
    const sessions = await connection.db.select().from(refreshSessions).where(eq(refreshSessions.userId, admin.id));
    expect(sessions).toHaveLength(2);
    expect(sessions.filter((session) => session.revokedAt !== null)).toHaveLength(1);
  });

  it('serves published category stages without authentication', async () => {
    const tournamentId = randomUUID();
    const categoryId = randomUUID();
    const stageId = randomUUID();
    await connection.db.insert(tournaments).values({ id: tournamentId, slug: 'public-stage-test', name: 'Public Stage Test', drawSeed: 1, publishedAt: new Date().toISOString() });
    await connection.db.insert(tournamentCategories).values({ id: categoryId, tournamentId, name: 'Singles', code: 'S', discipline: 'SINGLES', format: 'GROUP_KNOCKOUT' });
    await connection.db.insert(tournamentConfigurations).values({
      id: randomUUID(), tournamentId, categoryId, version: 1,
      format: DEFAULT_EXAMPLE_CONFIGURATION.format,
      groupStage: DEFAULT_EXAMPLE_CONFIGURATION.groupStage,
      qualification: DEFAULT_EXAMPLE_CONFIGURATION.qualification,
      knockout: DEFAULT_EXAMPLE_CONFIGURATION.knockout,
      scoring: DEFAULT_EXAMPLE_CONFIGURATION.scoring,
      standings: DEFAULT_EXAMPLE_CONFIGURATION.standings,
      draw: DEFAULT_EXAMPLE_CONFIGURATION.draw,
    });
    await connection.db.insert(stages).values({ id: stageId, categoryId, sequence: 1, name: 'Groups', type: 'GROUP' });

    const response = await request(app).get(`/api/v1/public/categories/${categoryId}/stages`);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body.data).toEqual([expect.objectContaining({ id: stageId, name: 'Groups', type: 'GROUP' })]);
    expect(response.body.data[0]).not.toHaveProperty('configSnapshot');
  });
});

describe('admin application workflows', () => {
  it('creates a tournament, materializes a team from registration, and activates a deterministic group draw', async () => {
    const admin = await seedUser('ADMIN', 'admin@example.test');
    const { token } = await login(admin.email, admin.password);

    const tournamentResponse = await request(app)
      .post('/api/v1/admin/tournaments')
      .set(bearer(token))
      .send({ name: 'Autumn Open', slug: 'autumn-open', drawSeed: 42 });
    expect(tournamentResponse.status).toBe(201);
    const tournamentId = tournamentResponse.body.data.id as string;

    const categoryResponse = await request(app)
      .post(`/api/v1/admin/tournaments/${tournamentId}/categories`)
      .set(bearer(token))
      .send({ name: 'Singles', code: 'S', discipline: 'SINGLES', format: 'GROUP_KNOCKOUT', minTeams: 2, configuration: twoTeamConfiguration() });
    expect(categoryResponse.status).toBe(201);
    const categoryId = categoryResponse.body.data.id as string;

    const playerIds: string[] = [];
    for (const fullName of ['Player One', 'Player Two']) {
      const player = await request(app).post('/api/v1/admin/players').set(bearer(token)).send({ fullName });
      playerIds.push(player.body.data.id as string);
      const registration = await request(app)
        .post(`/api/v1/admin/categories/${categoryId}/registrations`)
        .set(bearer(token))
        .send({ playerOneId: player.body.data.id });
      const confirmed = await request(app)
        .post(`/api/v1/admin/registrations/${registration.body.data.id as string}/confirm`)
        .set({ ...bearer(token), 'Idempotency-Key': `confirm-${fullName}` })
        .send({});
      expect(confirmed.status).toBe(200);
      expect(confirmed.body.data.teamId).toEqual(expect.any(String));
      const replayed = await request(app)
        .post(`/api/v1/admin/registrations/${registration.body.data.id as string}/confirm`)
        .set({ ...bearer(token), 'Idempotency-Key': `confirm-${fullName}` })
        .send({});
      expect(replayed.status).toBe(200);
      expect(replayed.body.data.teamId).toBe(confirmed.body.data.teamId);
    }

    const plan = await request(app).post(`/api/v1/admin/categories/${categoryId}/stages`).set({ ...bearer(token), 'Idempotency-Key': 'stage-plan' }).send({});
    expect(plan.status).toBe(200);
    const groupStageId = (plan.body.data as Array<{ id: string; type: string }>).find((stage) => stage.type === 'GROUP')?.id;
    expect(groupStageId).toEqual(expect.any(String));

    const activated = await request(app)
      .post(`/api/v1/admin/stages/${groupStageId as string}/activate`)
      .set({ ...bearer(token), 'Idempotency-Key': 'activate-group' })
      .send({ drawSeed: 99 });
    expect(activated.status).toBe(200);
    expect(activated.body.data.draw.groups).toHaveLength(1);
    expect(activated.body.data.draw.groups[0].members).toHaveLength(2);
    expect(await connection.db.select().from(matches)).toHaveLength(1);
    expect(await connection.db.select().from(groupMemberships)).toHaveLength(2);

    const changedConfiguration = {
      ...twoTeamConfiguration(),
      groupStage: { ...twoTeamConfiguration().groupStage, matchesPerOpponent: 2 },
    };
    const locked = await request(app)
      .put(`/api/v1/admin/categories/${categoryId}/configuration`)
      .set({ ...bearer(token), 'Idempotency-Key': 'locked-config' })
      .send({ configuration: changedConfiguration });
    expect(locked.status).toBe(409);
    expect(locked.body.error.code).toBe('CONFIGURATION_LOCKED');

    const overridden = await request(app)
      .post(`/api/v1/admin/categories/${categoryId}/configuration/override`)
      .set({ ...bearer(token), 'Idempotency-Key': 'override-config' })
      .send({ configuration: changedConfiguration, reason: 'Correct the published fixture count' });
    expect(overridden.status).toBe(200);
    expect(overridden.body.data.version).toBe(2);
  });
});

describe('scoring consistency', () => {
  it('rejects stale revisions and prevents one team from playing two live matches', async () => {
    const scorer = await seedUser('SCORER', 'scorer@example.test');
    const { token } = await login(scorer.email, scorer.password);
    const tournamentId = randomUUID();
    const categoryId = randomUUID();
    const stageId = randomUUID();
    const groupId = randomUUID();
    const teamA = randomUUID();
    const teamB = randomUUID();
    const teamC = randomUUID();
    await connection.db.insert(tournaments).values({ id: tournamentId, slug: 'live-test', name: 'Live Test', drawSeed: 1 });
    await connection.db.insert(tournamentCategories).values({ id: categoryId, tournamentId, name: 'Singles', code: 'S', discipline: 'SINGLES', format: 'GROUP_KNOCKOUT' });
    await connection.db.insert(teams).values([
      { id: teamA, categoryId, displayName: 'A' },
      { id: teamB, categoryId, displayName: 'B' },
      { id: teamC, categoryId, displayName: 'C' },
    ]);
    await connection.db.insert(stages).values({ id: stageId, categoryId, sequence: 1, name: 'Groups', type: 'GROUP' });
    await connection.db.insert(groups).values({ id: groupId, stageId, categoryId, name: 'A', displayOrder: 0 });
    const firstMatchId = randomUUID();
    const secondMatchId = randomUUID();
    await connection.db.insert(matches).values([
      { id: firstMatchId, tournamentId, categoryId, stageId, groupId, roundNumber: 1, roundLabel: 'Round 1', matchNumber: 1, homeTeamId: teamA, awayTeamId: teamB, assignedScorerId: scorer.id, scoringRulesSnapshot: DEFAULT_EXAMPLE_CONFIGURATION.scoring },
      { id: secondMatchId, tournamentId, categoryId, stageId, groupId, roundNumber: 2, roundLabel: 'Round 2', matchNumber: 2, homeTeamId: teamA, awayTeamId: teamC, assignedScorerId: scorer.id, scoringRulesSnapshot: DEFAULT_EXAMPLE_CONFIGURATION.scoring },
    ]);

    const assigned = await request(app).get('/api/v1/scorer/matches/assigned').set(bearer(token));
    expect(assigned.status).toBe(200);
    expect(assigned.body.data[0].context).toMatchObject({
      tournament: { id: tournamentId, name: 'Live Test' },
      category: { id: categoryId, name: 'Singles' },
      homeTeam: { id: teamA, displayName: 'A' },
    });

    const started = await request(app).post(`/api/v1/scorer/matches/${firstMatchId}/start`).set(bearer(token)).send({ expectedRevision: 0 });
    expect(started.status).toBe(200);
    expect(started.body.data.revision).toBe(1);
    expect(started.body.data.context.awayTeam).toMatchObject({ id: teamB, displayName: 'B' });

    const stale = await request(app).post(`/api/v1/scorer/matches/${firstMatchId}/sets`).set(bearer(token)).send({ expectedRevision: 0 });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('STALE_REVISION');

    const conflict = await request(app).post(`/api/v1/scorer/matches/${secondMatchId}/start`).set(bearer(token)).send({ expectedRevision: 0 });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('TEAM_ALREADY_PLAYING');
  });

  it('propagates a completed knockout winner exactly once into the downstream match', async () => {
    const scorer = await seedUser('SCORER', 'scorer@example.test');
    const { token } = await login(scorer.email, scorer.password);
    const tournamentId = randomUUID();
    const categoryId = randomUUID();
    const stageId = randomUUID();
    const bracketId = randomUUID();
    const teamA = randomUUID();
    const teamB = randomUUID();
    await connection.db.insert(tournaments).values({ id: tournamentId, slug: 'bracket-test', name: 'Bracket Test', drawSeed: 1 });
    await connection.db.insert(tournamentCategories).values({ id: categoryId, tournamentId, name: 'Singles', code: 'S', discipline: 'SINGLES', format: 'SINGLE_ELIMINATION' });
    await connection.db.insert(teams).values([{ id: teamA, categoryId, displayName: 'A' }, { id: teamB, categoryId, displayName: 'B' }]);
    await connection.db.insert(stages).values({ id: stageId, categoryId, sequence: 1, name: 'Knockout', type: 'KNOCKOUT' });
    await connection.db.insert(brackets).values({ id: bracketId, stageId, categoryId, size: 2, roundCount: 1, seedingStrategy: 'STANDARD_SEEDED' });
    const roundOneId = randomUUID();
    const championRoundId = randomUUID();
    await connection.db.insert(bracketRounds).values([
      { id: roundOneId, bracketId, categoryId, roundNumber: 1, name: 'Final', section: 'MAIN', slotCount: 2, hasMatches: true },
      { id: championRoundId, bracketId, categoryId, roundNumber: 2, name: 'Champion', section: 'MAIN', slotCount: 1, hasMatches: false },
    ]);
    const sourceA = randomUUID();
    const sourceB = randomUUID();
    const championSlot = randomUUID();
    await connection.db.insert(bracketSlots).values([
      { id: championSlot, bracketId, roundId: championRoundId, categoryId, structuralKey: 'r2s1', slotIndex: 1, sourceType: 'WINNER_OF' },
      { id: sourceA, bracketId, roundId: roundOneId, categoryId, structuralKey: 'r1s1', slotIndex: 1, teamId: teamA, sourceType: 'QUALIFIER', feedsIntoSlotId: championSlot, seedNumber: 1 },
      { id: sourceB, bracketId, roundId: roundOneId, categoryId, structuralKey: 'r1s2', slotIndex: 2, teamId: teamB, sourceType: 'QUALIFIER', feedsIntoSlotId: championSlot, seedNumber: 2 },
    ]);
    const matchId = randomUUID();
    await connection.db.insert(matches).values({ id: matchId, tournamentId, categoryId, stageId, bracketId, bracketSlotId: sourceA, roundNumber: 1, roundLabel: 'Final', matchNumber: 1, homeTeamId: teamA, awayTeamId: teamB, assignedScorerId: scorer.id, scoringRulesSnapshot: DEFAULT_EXAMPLE_CONFIGURATION.scoring });

    const completed = await request(app).post(`/api/v1/scorer/matches/${matchId}/walkover`).set(bearer(token)).send({ walkoverAgainstTeamId: teamB, expectedRevision: 0 });
    expect(completed.status).toBe(200);
    expect(completed.body.data.winnerTeamId).toBe(teamA);
    const slot = (await connection.db.select().from(bracketSlots).where(eq(bracketSlots.id, championSlot)))[0];
    expect(slot?.teamId).toBe(teamA);

    const replay = await request(app).post(`/api/v1/scorer/matches/${matchId}/walkover`).set(bearer(token)).send({ walkoverAgainstTeamId: teamB, expectedRevision: 0 });
    expect(replay.status).toBe(409);
    expect(replay.body.error.code).toBe('STALE_REVISION');
  });
});

describe('end-to-end competition flow', () => {
  it('scores groups, recomputes standings, qualifies teams, generates a bracket, and resolves the champion', async () => {
    const admin = await seedUser('ADMIN', 'pipeline-admin@example.test');
    const { token } = await login(admin.email, admin.password);
    const headers = bearer(token);
    const tournamentResponse = await request(app).post('/api/v1/admin/tournaments').set(headers).send({ name: 'Pipeline Open', slug: 'pipeline-open', drawSeed: 77 });
    const tournamentId = tournamentResponse.body.data.id as string;
    const configuration = {
      ...twoTeamConfiguration(),
      groupStage: { ...twoTeamConfiguration().groupStage, groupCount: 2, teamsPerGroup: 2 },
    };
    const categoryResponse = await request(app).post(`/api/v1/admin/tournaments/${tournamentId}/categories`).set(headers).send({ name: 'Open Singles', code: 'OS', discipline: 'SINGLES', format: 'GROUP_KNOCKOUT', minTeams: 4, configuration });
    const categoryId = categoryResponse.body.data.id as string;
    const teamRows = ['Alpha', 'Bravo', 'Charlie', 'Delta'].map((displayName, index) => ({ id: randomUUID(), categoryId, displayName, seed: index + 1 }));
    await connection.db.insert(teams).values(teamRows);

    const published = await request(app).post(`/api/v1/admin/tournaments/${tournamentId}/publish`).set({ ...headers, 'Idempotency-Key': 'publish-pipeline' }).send({});
    expect(published.status).toBe(200);
    const plan = await request(app).post(`/api/v1/admin/categories/${categoryId}/stages`).set({ ...headers, 'Idempotency-Key': 'pipeline-plan' }).send({});
    const stageRows = plan.body.data as Array<{ id: string; type: string }>;
    const groupStageId = stageRows.find((stage) => stage.type === 'GROUP')!.id;
    const knockoutStageId = stageRows.find((stage) => stage.type === 'KNOCKOUT')!.id;
    const activation = await request(app).post(`/api/v1/admin/stages/${groupStageId}/activate`).set({ ...headers, 'Idempotency-Key': 'pipeline-draw' }).send({ drawSeed: 123 });
    expect(activation.status).toBe(200);

    const groupMatchesResponse = await request(app).get('/api/v1/admin/matches').query({ categoryId }).set(headers);
    expect(groupMatchesResponse.status).toBe(200);
    const groupMatches = groupMatchesResponse.body.data as Array<{ id: string; homeTeamId: string; awayTeamId: string }>;
    expect(groupMatches).toHaveLength(2);
    const first = groupMatches[0]!;
    await request(app).post(`/api/v1/scorer/matches/${first.id}/start`).set(headers).send({ expectedRevision: 0 }).expect(200);
    await request(app).patch(`/api/v1/scorer/matches/${first.id}/sets/1`).set(headers).send({ homeScore: 21, awayScore: 10, expectedRevision: 1 }).expect(200);
    await request(app).post(`/api/v1/scorer/matches/${first.id}/sets/1/complete`).set(headers).send({ expectedRevision: 2 }).expect(200);
    await request(app).post(`/api/v1/scorer/matches/${first.id}/sets`).set(headers).send({ expectedRevision: 3 }).expect(200);
    await request(app).patch(`/api/v1/scorer/matches/${first.id}/sets/2`).set(headers).send({ homeScore: 21, awayScore: 12, expectedRevision: 4 }).expect(200);
    const normallyCompleted = await request(app).post(`/api/v1/scorer/matches/${first.id}/sets/2/complete`).set(headers).send({ expectedRevision: 5 });
    expect(normallyCompleted.body.data.status).toBe('COMPLETED');

    const second = groupMatches[1]!;
    await request(app).post(`/api/v1/scorer/matches/${second.id}/walkover`).set(headers).send({ walkoverAgainstTeamId: second.awayTeamId, expectedRevision: 0 }).expect(200);
    const standingsResponse = await request(app).post(`/api/v1/admin/categories/${categoryId}/standings/recompute`).set({ ...headers, 'Idempotency-Key': 'pipeline-standings' }).send({});
    expect(standingsResponse.status).toBe(200);
    expect(standingsResponse.body.data.tables).toHaveLength(2);
    const qualification = await request(app).get(`/api/v1/admin/categories/${categoryId}/qualification`).set(headers);
    expect(qualification.body.data.status).toBe('RESOLVED');
    expect(qualification.body.data.qualifiers).toHaveLength(2);

    await request(app).post(`/api/v1/admin/stages/${groupStageId}/complete`).set({ ...headers, 'Idempotency-Key': 'pipeline-group-complete' }).send({}).expect(200);
    await request(app).post(`/api/v1/admin/stages/${knockoutStageId}/activate`).set({ ...headers, 'Idempotency-Key': 'pipeline-ko-activate' }).send({}).expect(200);
    const generated = await request(app).post(`/api/v1/admin/stages/${knockoutStageId}/bracket/generate`).set({ ...headers, 'Idempotency-Key': 'pipeline-bracket' }).send({});
    expect(generated.status).toBe(200);
    const knockoutMatch = (generated.body.data.matches as Array<{ id: string; homeTeamId: string; awayTeamId: string }>)[0]!;
    await request(app).post(`/api/v1/scorer/matches/${knockoutMatch.id}/walkover`).set(headers).send({ walkoverAgainstTeamId: knockoutMatch.awayTeamId, expectedRevision: 0 }).expect(200);
    const champion = await request(app).get(`/api/v1/public/categories/${categoryId}/champion`);
    expect(champion.status).toBe(200);
    expect(champion.body.data.championTeamId).toBe(knockoutMatch.homeTeamId);
  });

  it('maps invalid completed-score corrections without partially writing the match', async () => {
    const admin = await seedUser('ADMIN', 'correction-admin@example.test');
    const { token } = await login(admin.email, admin.password);
    const tournamentId = randomUUID();
    const categoryId = randomUUID();
    const stageId = randomUUID();
    const groupId = randomUUID();
    const homeTeamId = randomUUID();
    const awayTeamId = randomUUID();
    const matchId = randomUUID();
    await connection.db.insert(tournaments).values({ id: tournamentId, slug: 'correction-test', name: 'Correction Test', drawSeed: 1 });
    await connection.db.insert(tournamentCategories).values({ id: categoryId, tournamentId, name: 'Singles', code: 'S', discipline: 'SINGLES', format: 'GROUP_KNOCKOUT' });
    await connection.db.insert(teams).values([{ id: homeTeamId, categoryId, displayName: 'Home' }, { id: awayTeamId, categoryId, displayName: 'Away' }]);
    await connection.db.insert(stages).values({ id: stageId, categoryId, sequence: 1, name: 'Groups', type: 'GROUP' });
    await connection.db.insert(groups).values({ id: groupId, stageId, categoryId, name: 'A', displayOrder: 0 });
    await connection.db.insert(matches).values({ id: matchId, tournamentId, categoryId, stageId, groupId, roundNumber: 1, roundLabel: 'Round 1', matchNumber: 1, homeTeamId, awayTeamId, status: 'COMPLETED', resultType: 'NORMAL', winnerTeamId: homeTeamId, homeSetsWon: 2, scoringRulesSnapshot: DEFAULT_EXAMPLE_CONFIGURATION.scoring });
    await connection.db.insert(matchSets).values([
      { id: randomUUID(), matchId, setNumber: 1, homeScore: 21, awayScore: 10, status: 'COMPLETED', winner: 'HOME' },
      { id: randomUUID(), matchId, setNumber: 2, homeScore: 21, awayScore: 12, status: 'COMPLETED', winner: 'HOME' },
    ]);

    const invalid = await request(app)
      .post(`/api/v1/admin/matches/${matchId}/correct`)
      .set({ ...bearer(token), 'Idempotency-Key': 'invalid-correction' })
      .send({ sets: [{ setNumber: 1, homeScore: 21, awayScore: 20 }], resultType: 'NORMAL', winnerTeamId: homeTeamId, reason: 'Operator typo' });
    expect(invalid.status).toBe(422);
    expect(invalid.body.error.code).toBe('SET_NOT_WON');
    const unchanged = (await connection.db.select().from(matches).where(eq(matches.id, matchId)))[0];
    expect(unchanged?.winnerTeamId).toBe(homeTeamId);
    expect(unchanged?.revision).toBe(0);

    const corrected = await request(app)
      .post(`/api/v1/admin/matches/${matchId}/correct`)
      .set({ ...bearer(token), 'Idempotency-Key': 'valid-correction' })
      .send({ sets: [{ setNumber: 1, homeScore: 10, awayScore: 21 }, { setNumber: 2, homeScore: 12, awayScore: 21 }], resultType: 'NORMAL', winnerTeamId: awayTeamId, reason: 'Score sheet verified' });
    expect(corrected.status).toBe(200);
    expect(corrected.body.data.winnerTeamId).toBe(awayTeamId);
  });
});

describe('concurrency and failure handling', () => {
  it('serializes simultaneous point submissions on the same match and only one wins', async () => {
    const scorer = await seedUser('SCORER', 'race-scorer@example.test');
    const { token } = await login(scorer.email, scorer.password);
    const tournamentId = randomUUID();
    const categoryId = randomUUID();
    const stageId = randomUUID();
    const groupId = randomUUID();
    const homeTeamId = randomUUID();
    const awayTeamId = randomUUID();
    const matchId = randomUUID();
    await connection.db.insert(tournaments).values({ id: tournamentId, slug: 'race-point', name: 'Race Point', drawSeed: 1 });
    await connection.db.insert(tournamentCategories).values({ id: categoryId, tournamentId, name: 'Singles', code: 'S', discipline: 'SINGLES', format: 'GROUP_KNOCKOUT' });
    await connection.db.insert(teams).values([{ id: homeTeamId, categoryId, displayName: 'Home' }, { id: awayTeamId, categoryId, displayName: 'Away' }]);
    await connection.db.insert(stages).values({ id: stageId, categoryId, sequence: 1, name: 'Groups', type: 'GROUP' });
    await connection.db.insert(groups).values({ id: groupId, stageId, categoryId, name: 'A', displayOrder: 0 });
    await connection.db.insert(matches).values({ id: matchId, tournamentId, categoryId, stageId, groupId, roundNumber: 1, roundLabel: 'Round 1', matchNumber: 1, homeTeamId, awayTeamId, assignedScorerId: scorer.id, scoringRulesSnapshot: DEFAULT_EXAMPLE_CONFIGURATION.scoring });

    const started = await request(app).post(`/api/v1/scorer/matches/${matchId}/start`).set(bearer(token)).send({ expectedRevision: 0 });
    expect(started.status).toBe(200);

    const attempt = () => request(app).post(`/api/v1/scorer/matches/${matchId}/sets/1/point`).set(bearer(token)).send({ team: 'HOME', expectedRevision: 1 });
    const [first, second] = await Promise.all([attempt(), attempt()]);
    const results = [first, second];
    expect(results.filter((response) => response.status === 200)).toHaveLength(1);
    expect(results.filter((response) => response.status === 409 && response.body.error.code === 'STALE_REVISION')).toHaveLength(1);

    const set = (await connection.db.select().from(matchSets).where(eq(matchSets.matchId, matchId)))[0];
    expect(set?.homeScore).toBe(1);
    const finalMatch = (await connection.db.select().from(matches).where(eq(matches.id, matchId)))[0];
    expect(finalMatch?.revision).toBe(2);
  });

  it('rejects starting two matches on the same court at the same time', async () => {
    const scorer = await seedUser('SCORER', 'race-court@example.test');
    const { token } = await login(scorer.email, scorer.password);
    const tournamentId = randomUUID();
    const categoryId = randomUUID();
    const stageId = randomUUID();
    const groupId = randomUUID();
    const courtId = randomUUID();
    await connection.db.insert(tournaments).values({ id: tournamentId, slug: 'race-court', name: 'Race Court', drawSeed: 1 });
    await connection.db.insert(tournamentCategories).values({ id: categoryId, tournamentId, name: 'Singles', code: 'S', discipline: 'SINGLES', format: 'GROUP_KNOCKOUT' });
    await connection.db.insert(courts).values({ id: courtId, tournamentId, name: 'Court 1' });
    await connection.db.insert(stages).values({ id: stageId, categoryId, sequence: 1, name: 'Groups', type: 'GROUP' });
    await connection.db.insert(groups).values({ id: groupId, stageId, categoryId, name: 'A', displayOrder: 0 });
    const teamIds = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await connection.db.insert(teams).values(teamIds.map((id, index) => ({ id, categoryId, displayName: `Team ${index + 1}` })));
    const matchOne = randomUUID();
    const matchTwo = randomUUID();
    await connection.db.insert(matches).values([
      { id: matchOne, tournamentId, categoryId, stageId, groupId, courtId, roundNumber: 1, roundLabel: 'Round 1', matchNumber: 1, homeTeamId: teamIds[0], awayTeamId: teamIds[1], assignedScorerId: scorer.id, scoringRulesSnapshot: DEFAULT_EXAMPLE_CONFIGURATION.scoring },
      { id: matchTwo, tournamentId, categoryId, stageId, groupId, courtId, roundNumber: 1, roundLabel: 'Round 1', matchNumber: 2, homeTeamId: teamIds[2], awayTeamId: teamIds[3], assignedScorerId: scorer.id, scoringRulesSnapshot: DEFAULT_EXAMPLE_CONFIGURATION.scoring },
    ]);

    const [first, second] = await Promise.all([
      request(app).post(`/api/v1/scorer/matches/${matchOne}/start`).set(bearer(token)).send({ expectedRevision: 0 }),
      request(app).post(`/api/v1/scorer/matches/${matchTwo}/start`).set(bearer(token)).send({ expectedRevision: 0 }),
    ]);
    const results = [first, second];
    expect(results.filter((response) => response.status === 200)).toHaveLength(1);
    expect(results.filter((response) => response.status === 409 && response.body.error.code === 'COURT_OCCUPIED')).toHaveLength(1);
  });

  it('rejects a team from starting two live matches requested at the same time', async () => {
    const scorer = await seedUser('SCORER', 'race-team@example.test');
    const { token } = await login(scorer.email, scorer.password);
    const tournamentId = randomUUID();
    const categoryId = randomUUID();
    const stageId = randomUUID();
    const groupId = randomUUID();
    const sharedTeamId = randomUUID();
    const opponentOneId = randomUUID();
    const opponentTwoId = randomUUID();
    await connection.db.insert(tournaments).values({ id: tournamentId, slug: 'race-team', name: 'Race Team', drawSeed: 1 });
    await connection.db.insert(tournamentCategories).values({ id: categoryId, tournamentId, name: 'Singles', code: 'S', discipline: 'SINGLES', format: 'GROUP_KNOCKOUT' });
    await connection.db.insert(teams).values([
      { id: sharedTeamId, categoryId, displayName: 'Shared' },
      { id: opponentOneId, categoryId, displayName: 'Opponent 1' },
      { id: opponentTwoId, categoryId, displayName: 'Opponent 2' },
    ]);
    await connection.db.insert(stages).values({ id: stageId, categoryId, sequence: 1, name: 'Groups', type: 'GROUP' });
    await connection.db.insert(groups).values({ id: groupId, stageId, categoryId, name: 'A', displayOrder: 0 });
    const matchOne = randomUUID();
    const matchTwo = randomUUID();
    await connection.db.insert(matches).values([
      { id: matchOne, tournamentId, categoryId, stageId, groupId, roundNumber: 1, roundLabel: 'Round 1', matchNumber: 1, homeTeamId: sharedTeamId, awayTeamId: opponentOneId, assignedScorerId: scorer.id, scoringRulesSnapshot: DEFAULT_EXAMPLE_CONFIGURATION.scoring },
      { id: matchTwo, tournamentId, categoryId, stageId, groupId, roundNumber: 2, roundLabel: 'Round 2', matchNumber: 2, homeTeamId: sharedTeamId, awayTeamId: opponentTwoId, assignedScorerId: scorer.id, scoringRulesSnapshot: DEFAULT_EXAMPLE_CONFIGURATION.scoring },
    ]);

    const [first, second] = await Promise.all([
      request(app).post(`/api/v1/scorer/matches/${matchOne}/start`).set(bearer(token)).send({ expectedRevision: 0 }),
      request(app).post(`/api/v1/scorer/matches/${matchTwo}/start`).set(bearer(token)).send({ expectedRevision: 0 }),
    ]);
    const results = [first, second];
    expect(results.filter((response) => response.status === 200)).toHaveLength(1);
    expect(results.filter((response) => response.status === 409 && response.body.error.code === 'TEAM_ALREADY_PLAYING')).toHaveLength(1);
  });

  it('deduplicates concurrent identical idempotent requests without creating duplicate teams', async () => {
    const admin = await seedUser('ADMIN', 'race-idempotent@example.test');
    const { token } = await login(admin.email, admin.password);
    const headers = bearer(token);
    const tournamentResponse = await request(app).post('/api/v1/admin/tournaments').set(headers).send({ name: 'Idempotent Race', slug: 'idempotent-race', drawSeed: 5 });
    const tournamentId = tournamentResponse.body.data.id as string;
    const categoryResponse = await request(app)
      .post(`/api/v1/admin/tournaments/${tournamentId}/categories`)
      .set(headers)
      .send({ name: 'Singles', code: 'S', discipline: 'SINGLES', format: 'GROUP_KNOCKOUT', minTeams: 2, configuration: twoTeamConfiguration() });
    const categoryId = categoryResponse.body.data.id as string;
    const player = await request(app).post('/api/v1/admin/players').set(headers).send({ fullName: 'Race Player' });
    const registration = await request(app).post(`/api/v1/admin/categories/${categoryId}/registrations`).set(headers).send({ playerOneId: player.body.data.id });
    const registrationId = registration.body.data.id as string;

    const attempt = () => request(app)
      .post(`/api/v1/admin/registrations/${registrationId}/confirm`)
      .set({ ...headers, 'Idempotency-Key': 'race-confirm' })
      .send({});
    const [first, second] = await Promise.all([attempt(), attempt()]);
    const results = [first, second];
    // Only one concurrent racer performs the mutation; the other is told the identical
    // request is already in flight (429) rather than double-applying it or blocking.
    const succeeded = results.filter((response) => response.status === 200);
    const inFlight = results.filter((response) => response.status === 429 && response.body.error.code === 'RATE_LIMITED');
    expect(succeeded).toHaveLength(1);
    expect(inFlight).toHaveLength(1);
    expect(succeeded[0]!.body.data.teamId).toEqual(expect.any(String));

    // Once the winner has completed, replaying the same key returns the cached result.
    const replay = await attempt();
    expect(replay.status).toBe(200);
    expect(replay.body.data.teamId).toBe(succeeded[0]!.body.data.teamId);

    const teamRows = await connection.db.select().from(teams).where(eq(teams.categoryId, categoryId));
    expect(teamRows).toHaveLength(1);
  });

  it('forbids a scorer from acting on a match outside their assignment and leaves it unchanged', async () => {
    const assigned = await seedUser('SCORER', 'assigned-scorer@example.test');
    const outsider = await seedUser('SCORER', 'outsider-scorer@example.test');
    const { token } = await login(outsider.email, outsider.password);
    const tournamentId = randomUUID();
    const categoryId = randomUUID();
    const stageId = randomUUID();
    const groupId = randomUUID();
    const homeTeamId = randomUUID();
    const awayTeamId = randomUUID();
    const matchId = randomUUID();
    await connection.db.insert(tournaments).values({ id: tournamentId, slug: 'unauthorized-scorer', name: 'Unauthorized Scorer', drawSeed: 1 });
    await connection.db.insert(tournamentCategories).values({ id: categoryId, tournamentId, name: 'Singles', code: 'S', discipline: 'SINGLES', format: 'GROUP_KNOCKOUT' });
    await connection.db.insert(teams).values([{ id: homeTeamId, categoryId, displayName: 'Home' }, { id: awayTeamId, categoryId, displayName: 'Away' }]);
    await connection.db.insert(stages).values({ id: stageId, categoryId, sequence: 1, name: 'Groups', type: 'GROUP' });
    await connection.db.insert(groups).values({ id: groupId, stageId, categoryId, name: 'A', displayOrder: 0 });
    await connection.db.insert(matches).values({ id: matchId, tournamentId, categoryId, stageId, groupId, roundNumber: 1, roundLabel: 'Round 1', matchNumber: 1, homeTeamId, awayTeamId, assignedScorerId: assigned.id, scoringRulesSnapshot: DEFAULT_EXAMPLE_CONFIGURATION.scoring });

    const response = await request(app).post(`/api/v1/scorer/matches/${matchId}/start`).set(bearer(token)).send({ expectedRevision: 0 });
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('FORBIDDEN');
    const unchanged = (await connection.db.select().from(matches).where(eq(matches.id, matchId)))[0];
    expect(unchanged?.status).toBe('SCHEDULED');
    expect(unchanged?.revision).toBe(0);
  });

  it('rejects an invalid match lifecycle transition and leaves the match unchanged', async () => {
    const scorer = await seedUser('SCORER', 'invalid-transition@example.test');
    const { token } = await login(scorer.email, scorer.password);
    const tournamentId = randomUUID();
    const categoryId = randomUUID();
    const stageId = randomUUID();
    const groupId = randomUUID();
    const homeTeamId = randomUUID();
    const awayTeamId = randomUUID();
    const matchId = randomUUID();
    await connection.db.insert(tournaments).values({ id: tournamentId, slug: 'invalid-transition', name: 'Invalid Transition', drawSeed: 1 });
    await connection.db.insert(tournamentCategories).values({ id: categoryId, tournamentId, name: 'Singles', code: 'S', discipline: 'SINGLES', format: 'GROUP_KNOCKOUT' });
    await connection.db.insert(teams).values([{ id: homeTeamId, categoryId, displayName: 'Home' }, { id: awayTeamId, categoryId, displayName: 'Away' }]);
    await connection.db.insert(stages).values({ id: stageId, categoryId, sequence: 1, name: 'Groups', type: 'GROUP' });
    await connection.db.insert(groups).values({ id: groupId, stageId, categoryId, name: 'A', displayOrder: 0 });
    await connection.db.insert(matches).values({ id: matchId, tournamentId, categoryId, stageId, groupId, roundNumber: 1, roundLabel: 'Round 1', matchNumber: 1, homeTeamId, awayTeamId, assignedScorerId: scorer.id, scoringRulesSnapshot: DEFAULT_EXAMPLE_CONFIGURATION.scoring });

    const response = await request(app).post(`/api/v1/scorer/matches/${matchId}/complete`).set(bearer(token)).send({ expectedRevision: 0 });
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('INVALID_MATCH_TRANSITION');
    const unchanged = (await connection.db.select().from(matches).where(eq(matches.id, matchId)))[0];
    expect(unchanged?.status).toBe('SCHEDULED');
    expect(unchanged?.revision).toBe(0);
  });

  it('commits match state as authoritative even when realtime publication fails', async () => {
    const scorer = await seedUser('SCORER', 'broken-realtime@example.test');
    const { token } = await login(scorer.email, scorer.password);
    const tournamentId = randomUUID();
    const categoryId = randomUUID();
    const stageId = randomUUID();
    const groupId = randomUUID();
    const homeTeamId = randomUUID();
    const awayTeamId = randomUUID();
    const matchId = randomUUID();
    await connection.db.insert(tournaments).values({ id: tournamentId, slug: 'broken-realtime', name: 'Broken Realtime', drawSeed: 1 });
    await connection.db.insert(tournamentCategories).values({ id: categoryId, tournamentId, name: 'Singles', code: 'S', discipline: 'SINGLES', format: 'GROUP_KNOCKOUT' });
    await connection.db.insert(teams).values([{ id: homeTeamId, categoryId, displayName: 'Home' }, { id: awayTeamId, categoryId, displayName: 'Away' }]);
    await connection.db.insert(stages).values({ id: stageId, categoryId, sequence: 1, name: 'Groups', type: 'GROUP' });
    await connection.db.insert(groups).values({ id: groupId, stageId, categoryId, name: 'A', displayOrder: 0 });
    await connection.db.insert(matches).values({ id: matchId, tournamentId, categoryId, stageId, groupId, roundNumber: 1, roundLabel: 'Round 1', matchNumber: 1, homeTeamId, awayTeamId, assignedScorerId: scorer.id, scoringRulesSnapshot: DEFAULT_EXAMPLE_CONFIGURATION.scoring });

    const brokenRealtime = {
      tournamentChanged: () => Promise.reject(new Error('socket unavailable')),
      categoryChanged: () => Promise.reject(new Error('socket unavailable')),
      matchChanged: () => Promise.reject(new Error('socket unavailable')),
    };
    const degradedApp = createApp(createApplicationContext(config, connection.db, connection, brokenRealtime));

    const response = await request(degradedApp).post(`/api/v1/scorer/matches/${matchId}/start`).set(bearer(token)).send({ expectedRevision: 0 });
    expect(response.status).toBe(200);
    expect(response.body.data.status).toBe('IN_PROGRESS');
    const persisted = (await connection.db.select().from(matches).where(eq(matches.id, matchId)))[0];
    expect(persisted?.status).toBe('IN_PROGRESS');
    expect(persisted?.revision).toBe(1);
  });
});

