import { randomUUID } from 'node:crypto';

import {
  bracketRounds,
  bracketSlots,
  brackets,
  communities,
  communityMemberships,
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
  COMMUNITY_INVITATION_TTL_SECONDS: 604_800,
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

/** Identity only — no role, no community (matches the post-MC-6 `users` table). */
async function seedUser(email: string, password = 'correct horse battery staple') {
  const id = randomUUID();
  await connection.db.insert(users).values({
    id,
    email,
    passwordHash: await argon2.hash(password, { type: argon2.argon2id }),
    fullName: `User ${id}`,
  });
  return { id, email, password };
}

/** A bare tenant to hang a directly-inserted `tournaments` row off of. */
async function seedCommunity() {
  const id = randomUUID();
  await connection.db.insert(communities).values({ id, name: `Community ${id}`, slug: `community-${id}` });
  return { id };
}

async function grantMembership(communityId: string, userId: string, role: 'OWNER' | 'ADMIN' | 'MEMBER') {
  await connection.db.insert(communityMemberships).values({ id: randomUUID(), communityId, userId, role });
}

/** The common fixture: a user who holds `role` in their own freshly created community. */
async function seedMember(role: 'OWNER' | 'ADMIN' | 'MEMBER', email: string, password = 'correct horse battery staple') {
  const user = await seedUser(email, password);
  const community = await seedCommunity();
  await grantMembership(community.id, user.id, role);
  return { ...user, communityId: community.id };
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
  it('rotates refresh sessions and denies a foreign community member access to admin routes', async () => {
    const admin = await seedMember('ADMIN', 'admin@example.test');
    // A user with no membership at all in `admin`'s community — there is no global
    // SCORER/ADMIN role any more (MC-6/MC-7), so denial has to come from tenancy.
    const outsider = await seedUser('outsider@example.test');
    const adminLogin = await login(admin.email, admin.password);
    const outsiderLogin = await login(outsider.email, outsider.password);

    const forbidden = await request(app)
      .get('/api/v1/admin/tournaments')
      .query({ communityId: admin.communityId })
      .set(bearer(outsiderLogin.token));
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
    const community = await seedCommunity();
    await connection.db.insert(tournaments).values({ id: tournamentId, communityId: community.id, slug: 'public-stage-test', name: 'Public Stage Test', drawSeed: 1, publishedAt: new Date().toISOString() });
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
    const admin = await seedMember('ADMIN', 'admin@example.test');
    const { token } = await login(admin.email, admin.password);

    const tournamentResponse = await request(app)
      .post('/api/v1/admin/tournaments')
      .set(bearer(token))
      .send({ name: 'Autumn Open', slug: 'autumn-open', drawSeed: 42, communityId: admin.communityId });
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
      const player = await request(app).post('/api/v1/admin/players').set(bearer(token)).send({ fullName, communityId: admin.communityId });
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
    const scorer = await seedUser('scorer@example.test');
    const { token } = await login(scorer.email, scorer.password);
    const community = await seedCommunity();
    const tournamentId = randomUUID();
    const categoryId = randomUUID();
    const stageId = randomUUID();
    const groupId = randomUUID();
    const teamA = randomUUID();
    const teamB = randomUUID();
    const teamC = randomUUID();
    await connection.db.insert(tournaments).values({ id: tournamentId, communityId: community.id, slug: 'live-test', name: 'Live Test', drawSeed: 1 });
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
    const scorer = await seedUser('scorer@example.test');
    const { token } = await login(scorer.email, scorer.password);
    const community = await seedCommunity();
    const tournamentId = randomUUID();
    const categoryId = randomUUID();
    const stageId = randomUUID();
    const bracketId = randomUUID();
    const teamA = randomUUID();
    const teamB = randomUUID();
    await connection.db.insert(tournaments).values({ id: tournamentId, communityId: community.id, slug: 'bracket-test', name: 'Bracket Test', drawSeed: 1 });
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
    const admin = await seedMember('ADMIN', 'pipeline-admin@example.test');
    const { token } = await login(admin.email, admin.password);
    const headers = bearer(token);
    const tournamentResponse = await request(app).post('/api/v1/admin/tournaments').set(headers).send({ name: 'Pipeline Open', slug: 'pipeline-open', drawSeed: 77, communityId: admin.communityId });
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
    const admin = await seedMember('ADMIN', 'correction-admin@example.test');
    const { token } = await login(admin.email, admin.password);
    const tournamentId = randomUUID();
    const categoryId = randomUUID();
    const stageId = randomUUID();
    const groupId = randomUUID();
    const homeTeamId = randomUUID();
    const awayTeamId = randomUUID();
    const matchId = randomUUID();
    await connection.db.insert(tournaments).values({ id: tournamentId, communityId: admin.communityId, slug: 'correction-test', name: 'Correction Test', drawSeed: 1 });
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
    const scorer = await seedUser('race-scorer@example.test');
    const { token } = await login(scorer.email, scorer.password);
    const community = await seedCommunity();
    const tournamentId = randomUUID();
    const categoryId = randomUUID();
    const stageId = randomUUID();
    const groupId = randomUUID();
    const homeTeamId = randomUUID();
    const awayTeamId = randomUUID();
    const matchId = randomUUID();
    await connection.db.insert(tournaments).values({ id: tournamentId, communityId: community.id, slug: 'race-point', name: 'Race Point', drawSeed: 1 });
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
    const scorer = await seedUser('race-court@example.test');
    const { token } = await login(scorer.email, scorer.password);
    const community = await seedCommunity();
    const tournamentId = randomUUID();
    const categoryId = randomUUID();
    const stageId = randomUUID();
    const groupId = randomUUID();
    const courtId = randomUUID();
    await connection.db.insert(tournaments).values({ id: tournamentId, communityId: community.id, slug: 'race-court', name: 'Race Court', drawSeed: 1 });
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
    const scorer = await seedUser('race-team@example.test');
    const { token } = await login(scorer.email, scorer.password);
    const community = await seedCommunity();
    const tournamentId = randomUUID();
    const categoryId = randomUUID();
    const stageId = randomUUID();
    const groupId = randomUUID();
    const sharedTeamId = randomUUID();
    const opponentOneId = randomUUID();
    const opponentTwoId = randomUUID();
    await connection.db.insert(tournaments).values({ id: tournamentId, communityId: community.id, slug: 'race-team', name: 'Race Team', drawSeed: 1 });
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
    const admin = await seedMember('ADMIN', 'race-idempotent@example.test');
    const { token } = await login(admin.email, admin.password);
    const headers = bearer(token);
    const tournamentResponse = await request(app).post('/api/v1/admin/tournaments').set(headers).send({ name: 'Idempotent Race', slug: 'idempotent-race', drawSeed: 5, communityId: admin.communityId });
    const tournamentId = tournamentResponse.body.data.id as string;
    const categoryResponse = await request(app)
      .post(`/api/v1/admin/tournaments/${tournamentId}/categories`)
      .set(headers)
      .send({ name: 'Singles', code: 'S', discipline: 'SINGLES', format: 'GROUP_KNOCKOUT', minTeams: 2, configuration: twoTeamConfiguration() });
    const categoryId = categoryResponse.body.data.id as string;
    const player = await request(app).post('/api/v1/admin/players').set(headers).send({ fullName: 'Race Player', communityId: admin.communityId });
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
    const assigned = await seedUser('assigned-scorer@example.test');
    const outsider = await seedUser('outsider-scorer@example.test');
    const { token } = await login(outsider.email, outsider.password);
    const community = await seedCommunity();
    const tournamentId = randomUUID();
    const categoryId = randomUUID();
    const stageId = randomUUID();
    const groupId = randomUUID();
    const homeTeamId = randomUUID();
    const awayTeamId = randomUUID();
    const matchId = randomUUID();
    await connection.db.insert(tournaments).values({ id: tournamentId, communityId: community.id, slug: 'unauthorized-scorer', name: 'Unauthorized Scorer', drawSeed: 1 });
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
    const scorer = await seedUser('invalid-transition@example.test');
    const { token } = await login(scorer.email, scorer.password);
    const community = await seedCommunity();
    const tournamentId = randomUUID();
    const categoryId = randomUUID();
    const stageId = randomUUID();
    const groupId = randomUUID();
    const homeTeamId = randomUUID();
    const awayTeamId = randomUUID();
    const matchId = randomUUID();
    await connection.db.insert(tournaments).values({ id: tournamentId, communityId: community.id, slug: 'invalid-transition', name: 'Invalid Transition', drawSeed: 1 });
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
    const scorer = await seedUser('broken-realtime@example.test');
    const { token } = await login(scorer.email, scorer.password);
    const community = await seedCommunity();
    const tournamentId = randomUUID();
    const categoryId = randomUUID();
    const stageId = randomUUID();
    const groupId = randomUUID();
    const homeTeamId = randomUUID();
    const awayTeamId = randomUUID();
    const matchId = randomUUID();
    await connection.db.insert(tournaments).values({ id: tournamentId, communityId: community.id, slug: 'broken-realtime', name: 'Broken Realtime', drawSeed: 1 });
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

describe('tenant isolation (MC-10)', () => {
  it('creates a community and atomically grants the creator OWNER', async () => {
    const founder = await seedUser('founder@example.test');
    const { token } = await login(founder.email, founder.password);

    const created = await request(app)
      .post('/api/v1/communities')
      .set(bearer(token))
      .send({ name: 'Founders Club', slug: `founders-${randomUUID()}` });
    expect(created.status).toBe(201);
    const communityId = created.body.data.id as string;

    const mine = await request(app).get('/api/v1/communities').set(bearer(token));
    expect(mine.status).toBe(200);
    expect(mine.body.data).toEqual(expect.arrayContaining([expect.objectContaining({ id: communityId, role: 'OWNER' })]));

    const me = await request(app).get('/api/v1/auth/me').set(bearer(token));
    expect(me.body.data.communities).toEqual(expect.arrayContaining([expect.objectContaining({ id: communityId, role: 'OWNER' })]));
  });

  it('forbids a community A admin from reading or writing community B tournament resources, distinguishing 403 from 404', async () => {
    const adminA = await seedMember('ADMIN', 'admin-a@example.test');
    const adminB = await seedMember('ADMIN', 'admin-b@example.test');
    const { token: tokenA } = await login(adminA.email, adminA.password);
    const { token: tokenB } = await login(adminB.email, adminB.password);

    const tournamentBResponse = await request(app)
      .post('/api/v1/admin/tournaments')
      .set(bearer(tokenB))
      .send({ name: 'Community B Open', slug: `community-b-${randomUUID()}`, communityId: adminB.communityId });
    expect(tournamentBResponse.status).toBe(201);
    const tournamentBId = tournamentBResponse.body.data.id as string;

    const categoryBResponse = await request(app)
      .post(`/api/v1/admin/tournaments/${tournamentBId}/categories`)
      .set(bearer(tokenB))
      .send({ name: 'Singles', code: 'S', discipline: 'SINGLES', format: 'GROUP_KNOCKOUT', minTeams: 2, configuration: twoTeamConfiguration() });
    expect(categoryBResponse.status).toBe(201);

    const readForeign = await request(app).get(`/api/v1/admin/tournaments/${tournamentBId}`).set(bearer(tokenA));
    expect(readForeign.status).toBe(403);
    expect(readForeign.body.error.code).toBe('FORBIDDEN');

    const updateForeign = await request(app).patch(`/api/v1/admin/tournaments/${tournamentBId}`).set(bearer(tokenA)).send({ name: 'Hijacked' });
    expect(updateForeign.status).toBe(403);
    expect(updateForeign.body.error.code).toBe('FORBIDDEN');

    const listCategoriesForeign = await request(app).get(`/api/v1/admin/tournaments/${tournamentBId}/categories`).set(bearer(tokenA));
    expect(listCategoriesForeign.status).toBe(403);

    const createCategoryForeign = await request(app)
      .post(`/api/v1/admin/tournaments/${tournamentBId}/categories`)
      .set(bearer(tokenA))
      .send({ name: 'Doubles', code: 'D', discipline: 'SINGLES', format: 'GROUP_KNOCKOUT', minTeams: 2, configuration: twoTeamConfiguration() });
    expect(createCategoryForeign.status).toBe(403);

    const listPlayersForeign = await request(app).get('/api/v1/admin/players').query({ communityId: adminB.communityId }).set(bearer(tokenA));
    expect(listPlayersForeign.status).toBe(403);

    // Same shape of request, but the resource genuinely does not exist anywhere —
    // must read as 404, never conflated with the 403s above.
    const missing = await request(app).get(`/api/v1/admin/tournaments/${randomUUID()}`).set(bearer(tokenA));
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('NOT_FOUND');
  });

  it('keeps community roles independent: ADMIN in one community and MEMBER in another cannot administer the second', async () => {
    const adminA = await seedMember('ADMIN', 'dual-role@example.test');
    const communityB = await seedCommunity();
    await grantMembership(communityB.id, adminA.id, 'MEMBER');
    const { token } = await login(adminA.email, adminA.password);

    const tournamentAResponse = await request(app)
      .post('/api/v1/admin/tournaments')
      .set(bearer(token))
      .send({ name: 'Community A Open', slug: `community-a-${randomUUID()}`, communityId: adminA.communityId });
    expect(tournamentAResponse.status).toBe(201);

    const tournamentBResponse = await request(app)
      .post('/api/v1/admin/tournaments')
      .set(bearer(token))
      .send({ name: 'Community B Closed', slug: `community-b-closed-${randomUUID()}`, communityId: communityB.id });
    expect(tournamentBResponse.status).toBe(403);
    expect(tournamentBResponse.body.error.code).toBe('FORBIDDEN');
  });

  it('denies a plain MEMBER from performing admin actions on their own community tournament', async () => {
    const owner = await seedMember('OWNER', 'owner-of-members@example.test');
    const member = await seedUser('plain-member@example.test');
    await grantMembership(owner.communityId, member.id, 'MEMBER');
    const { token: ownerToken } = await login(owner.email, owner.password);
    const { token: memberToken } = await login(member.email, member.password);

    const tournamentResponse = await request(app)
      .post('/api/v1/admin/tournaments')
      .set(bearer(ownerToken))
      .send({ name: 'Member Test Open', slug: `member-test-${randomUUID()}`, communityId: owner.communityId });
    const tournamentId = tournamentResponse.body.data.id as string;

    const asMember = await request(app).get(`/api/v1/admin/tournaments/${tournamentId}`).set(bearer(memberToken));
    expect(asMember.status).toBe(403);
    expect(asMember.body.error.code).toBe('FORBIDDEN');
  });

  it('rejects a scorer assignment when the target user is not a member of the assignment community', async () => {
    const owner = await seedMember('OWNER', 'assign-owner@example.test');
    const outsider = await seedUser('assign-outsider@example.test');
    const { token } = await login(owner.email, owner.password);

    const tournamentResponse = await request(app)
      .post('/api/v1/admin/tournaments')
      .set(bearer(token))
      .send({ name: 'Assignment Guard Open', slug: `assignment-guard-${randomUUID()}`, communityId: owner.communityId });
    const tournamentId = tournamentResponse.body.data.id as string;
    const categoryResponse = await request(app)
      .post(`/api/v1/admin/tournaments/${tournamentId}/categories`)
      .set(bearer(token))
      .send({ name: 'Singles', code: 'S', discipline: 'SINGLES', format: 'GROUP_KNOCKOUT', minTeams: 2, configuration: twoTeamConfiguration() });
    const categoryId = categoryResponse.body.data.id as string;

    const assignment = await request(app)
      .post(`/api/v1/admin/users/${outsider.id}/assignments`)
      .set(bearer(token))
      .send({ tournamentId, categoryId });
    expect(assignment.status).toBe(400);
    expect(assignment.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('does not let a scorer assignment scoped to one community be used to score a match in another', async () => {
    const ownerA = await seedMember('OWNER', 'owner-a-scorer@example.test');
    const communityB = await seedCommunity();
    const scorer = await seedUser('cross-scorer@example.test');
    await grantMembership(ownerA.communityId, scorer.id, 'MEMBER');
    const { token: ownerAToken } = await login(ownerA.email, ownerA.password);
    const { token: scorerToken } = await login(scorer.email, scorer.password);

    const tournamentAResponse = await request(app)
      .post('/api/v1/admin/tournaments')
      .set(bearer(ownerAToken))
      .send({ name: 'Scorer A Open', slug: `scorer-a-${randomUUID()}`, communityId: ownerA.communityId });
    const tournamentAId = tournamentAResponse.body.data.id as string;
    const categoryAResponse = await request(app)
      .post(`/api/v1/admin/tournaments/${tournamentAId}/categories`)
      .set(bearer(ownerAToken))
      .send({ name: 'Singles', code: 'S', discipline: 'SINGLES', format: 'GROUP_KNOCKOUT', minTeams: 2, configuration: twoTeamConfiguration() });
    const categoryAId = categoryAResponse.body.data.id as string;

    const assignment = await request(app)
      .post(`/api/v1/admin/users/${scorer.id}/assignments`)
      .set(bearer(ownerAToken))
      .send({ tournamentId: tournamentAId, categoryId: categoryAId });
    expect(assignment.status).toBe(201);

    const tournamentBId = randomUUID();
    const categoryBId = randomUUID();
    const stageBId = randomUUID();
    const groupBId = randomUUID();
    const homeTeamBId = randomUUID();
    const awayTeamBId = randomUUID();
    const matchBId = randomUUID();
    await connection.db.insert(tournaments).values({ id: tournamentBId, communityId: communityB.id, slug: 'cross-tenant-b', name: 'Cross Tenant B', drawSeed: 1 });
    await connection.db.insert(tournamentCategories).values({ id: categoryBId, tournamentId: tournamentBId, name: 'Singles', code: 'S', discipline: 'SINGLES', format: 'GROUP_KNOCKOUT' });
    await connection.db.insert(teams).values([{ id: homeTeamBId, categoryId: categoryBId, displayName: 'Home' }, { id: awayTeamBId, categoryId: categoryBId, displayName: 'Away' }]);
    await connection.db.insert(stages).values({ id: stageBId, categoryId: categoryBId, sequence: 1, name: 'Groups', type: 'GROUP' });
    await connection.db.insert(groups).values({ id: groupBId, stageId: stageBId, categoryId: categoryBId, name: 'A', displayOrder: 0 });
    await connection.db.insert(matches).values({ id: matchBId, tournamentId: tournamentBId, categoryId: categoryBId, stageId: stageBId, groupId: groupBId, roundNumber: 1, roundLabel: 'Round 1', matchNumber: 1, homeTeamId: homeTeamBId, awayTeamId: awayTeamBId, scoringRulesSnapshot: DEFAULT_EXAMPLE_CONFIGURATION.scoring });

    const attempt = await request(app).post(`/api/v1/scorer/matches/${matchBId}/start`).set(bearer(scorerToken)).send({ expectedRevision: 0 });
    expect(attempt.status).toBe(403);
    expect(attempt.body.error.code).toBe('FORBIDDEN');
  });

  it('invites, registers, and accepts into the correct community role — guarding against replay and a mismatched email', async () => {
    const owner = await seedMember('OWNER', 'invite-owner@example.test');
    const { token: ownerToken } = await login(owner.email, owner.password);
    const inviteeEmail = 'invitee@example.test';

    const invitation = await request(app)
      .post(`/api/v1/communities/${owner.communityId}/invitations`)
      .set(bearer(ownerToken))
      .send({ email: inviteeEmail, role: 'ADMIN' });
    expect(invitation.status).toBe(201);
    const inviteToken = invitation.body.data.token as string;
    expect(inviteToken).toEqual(expect.any(String));

    const preview = await request(app).get(`/api/v1/invitations/${inviteToken}/preview`);
    expect(preview.status).toBe(200);
    expect(preview.body.data).toMatchObject({ email: inviteeEmail, role: 'ADMIN', status: 'PENDING' });

    const wrongPassword = 'correct horse battery staple';
    await request(app).post('/api/v1/auth/register').send({ email: 'wrong-person@example.test', password: wrongPassword, fullName: 'Wrong Person' }).expect(201);
    const wrongEmailLogin = await login('wrong-person@example.test', wrongPassword);
    const wrongEmailAccept = await request(app).post(`/api/v1/invitations/${inviteToken}/accept`).set(bearer(wrongEmailLogin.token));
    expect(wrongEmailAccept.status).toBe(403);
    expect(wrongEmailAccept.body.error.code).toBe('FORBIDDEN');

    await request(app).post('/api/v1/auth/register').send({ email: inviteeEmail, password: wrongPassword, fullName: 'Invitee Person' }).expect(201);
    const inviteeLogin = await login(inviteeEmail, wrongPassword);

    const accepted = await request(app).post(`/api/v1/invitations/${inviteToken}/accept`).set(bearer(inviteeLogin.token));
    expect(accepted.status).toBe(200);
    expect(accepted.body.data.role).toBe('ADMIN');

    const me = await request(app).get('/api/v1/auth/me').set(bearer(inviteeLogin.token));
    expect(me.body.data.communities).toEqual(expect.arrayContaining([expect.objectContaining({ id: owner.communityId, role: 'ADMIN' })]));

    const replay = await request(app).post(`/api/v1/invitations/${inviteToken}/accept`).set(bearer(inviteeLogin.token));
    expect(replay.status).toBe(400);
    expect(replay.body.error.code).toBe('VALIDATION_FAILED');
  });
});

