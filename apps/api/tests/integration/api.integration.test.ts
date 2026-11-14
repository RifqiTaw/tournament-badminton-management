import { randomUUID } from 'node:crypto';

import {
  auditLog,
  bracketRounds,
  bracketSlots,
  brackets,
  clubs,
  communities,
  communityMemberships,
  communityPlayerProfiles,
  courts,
  createDatabase,
  externalLinks,
  groupMemberships,
  groups,
  matches,
  matchSets,
  relaySegments,
  scheduleRuns,
  playerAffiliations,
  players,
  playerStewardships,
  refreshSessions,
  registrations,
  stages,
  teamMembers,
  teamRosterMembers,
  teams,
  testDatabaseUrl,
  tournamentCategories,
  tournamentConfigurations,
  tournaments,
  users,
} from '@tournament/database';
import {
  bracketViewSchema,
  generatedScheduleRunMetricsSchema,
  liveReplanMetricsSchema,
  liveStatusSchema,
  matchDetailSchema,
  scheduleRunApplyResultSchema,
  scheduleBoardSchema,
  scheduleRunPreviewSchema,
  scheduleRunValidationSchema,
  type MatchDetail,
  type RelayCommandRequest,
} from '@tournament/contracts';
import { DEFAULT_EXAMPLE_CONFIGURATION } from '@tournament/domain';
import { validateSchedule } from '@tournament/scheduler';
import argon2 from 'argon2';
import { and, eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.js';
import { createApplicationContext, type Principal } from '../../src/application/context.js';
import { assertScheduleRunTransition, createSchedulingService } from '../../src/application/scheduling-service.js';
import { loadTournamentSchedule } from '../../src/application/tournament-schedule.js';
import type { ApiConfig } from '../../src/config.js';
import { tmsEventSchema, type TmsClient } from '../../src/integrations/tms-client.js';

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
  TRUST_PROXY: false,
  MIGRATE_ON_START: false,
};
let app = createApp(createApplicationContext(config, connection.db, connection));

async function resetDatabase(): Promise<void> {
  await connection.db.execute(sql`
    truncate table
      external_links, idempotency_records, refresh_sessions, audit_log, scorer_assignments,
      tie_break_decisions, standings_snapshots, match_sets, matches,
      bracket_slots, bracket_rounds, brackets, group_memberships, groups,
      stages, team_members, registrations, teams,
      player_affiliations, clubs, player_stewardships, community_player_profiles, players,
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

describe('client address for rate limiting', () => {
  const attempt = (target: ReturnType<typeof createApp>, forwarded?: string) => {
    const call = request(target).post('/api/v1/auth/login');
    return (forwarded === undefined ? call : call.set('X-Forwarded-For', forwarded)).send({ email: 'nobody@example.test', password: 'wrong password entirely' });
  };

  it('ignores X-Forwarded-For unless a proxy is trusted, so a caller cannot dodge or spend another clients limit', async () => {
    const direct = createApp(createApplicationContext(config, connection.db, connection));
    const statuses: number[] = [];
    // Six different claimed addresses: if any were believed, none of them would reach the limit of five.
    for (const claimed of ['1.1.1.1', '2.2.2.2', '3.3.3.3', '4.4.4.4', '5.5.5.5', '6.6.6.6']) statuses.push((await attempt(direct, claimed)).status);
    expect(statuses.slice(0, 5)).toEqual([401, 401, 401, 401, 401]);
    expect(statuses[5]).toBe(429);
  });

  it('keys each client separately behind a trusted proxy, counting the header from the right', async () => {
    const behindProxy = createApp(createApplicationContext({ ...config, TRUST_PROXY: 1 }, connection.db, connection));
    for (let index = 0; index < 5; index += 1) expect((await attempt(behindProxy, '10.0.0.1')).status).toBe(401);
    expect((await attempt(behindProxy, '10.0.0.1')).status).toBe(429);
    // Another client is unaffected …
    expect((await attempt(behindProxy, '10.0.0.2')).status).toBe(401);
    // … and prepending a fake address to the blocked client's header does not escape its limit.
    expect((await attempt(behindProxy, '9.9.9.9, 10.0.0.1')).status).toBe(429);
  });
});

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

  it('lets an organiser hand-place groups and bracket slots without changing the configured draw', async () => {
    const admin = await seedMember('ADMIN', 'manual-draw-admin@example.test');
    const { token } = await login(admin.email, admin.password);
    const headers = bearer(token);
    const tournamentId = (await request(app).post('/api/v1/admin/tournaments').set(headers).send({ name: 'Manual Open', slug: 'manual-open', drawSeed: 5, communityId: admin.communityId })).body.data.id as string;
    const configuration = { ...twoTeamConfiguration(), groupStage: { ...twoTeamConfiguration().groupStage, groupCount: 2, teamsPerGroup: 2 } };
    const categoryId = (await request(app).post(`/api/v1/admin/tournaments/${tournamentId}/categories`).set(headers).send({ name: 'Open Singles', code: 'OS', discipline: 'SINGLES', format: 'GROUP_KNOCKOUT', minTeams: 4, configuration })).body.data.id as string;
    const [alpha, bravo, charlie, delta] = ['Alpha', 'Bravo', 'Charlie', 'Delta'].map((displayName, index) => ({ id: randomUUID(), categoryId, displayName, seed: index + 1 }));
    await connection.db.insert(teams).values([alpha!, bravo!, charlie!, delta!]);
    await request(app).post(`/api/v1/admin/tournaments/${tournamentId}/publish`).set({ ...headers, 'Idempotency-Key': 'manual-publish' }).send({}).expect(200);
    const stageRows = (await request(app).post(`/api/v1/admin/categories/${categoryId}/stages`).set({ ...headers, 'Idempotency-Key': 'manual-plan' }).send({})).body.data as Array<{ id: string; type: string }>;
    const groupStageId = stageRows.find((stage) => stage.type === 'GROUP')!.id;
    const knockoutStageId = stageRows.find((stage) => stage.type === 'KNOCKOUT')!.id;

    const incomplete = await request(app).post(`/api/v1/admin/stages/${groupStageId}/preview-draw`).set(headers).send({ method: 'MANUAL' });
    expect(incomplete.status).toBe(422);
    expect(incomplete.body.error.code).toBe('INVALID_DRAW');

    // Seeded snake would split 1/2 across groups; the organiser deliberately pairs them.
    const placement = { [alpha!.id]: 0, [bravo!.id]: 0, [charlie!.id]: 1, [delta!.id]: 1 };
    const activation = await request(app).post(`/api/v1/admin/stages/${groupStageId}/activate`).set({ ...headers, 'Idempotency-Key': 'manual-draw' }).send({ method: 'MANUAL', manualPlacement: placement });
    expect(activation.status, JSON.stringify(activation.body)).toBe(200);
    const groupsResponse = await request(app).get(`/api/v1/admin/stages/${groupStageId}/groups`).set(headers);
    const groups = groupsResponse.body.data as Array<{ displayOrder: number; memberships: Array<{ teamId: string; assignmentMethod: string }> }>;
    const membersOf = (order: number) => groups.find((group) => group.displayOrder === order)!.memberships.map((member) => member.teamId).sort();
    expect(membersOf(0)).toEqual([alpha!.id, bravo!.id].sort());
    expect(membersOf(1)).toEqual([charlie!.id, delta!.id].sort());
    expect(groups.flatMap((group) => group.memberships).every((member) => member.assignmentMethod === 'MANUAL')).toBe(true);
    const savedConfiguration = await request(app).get(`/api/v1/admin/categories/${categoryId}/configuration`).set(headers);
    expect(savedConfiguration.body.data.draw.method).toBe(configuration.draw.method);

    const groupMatches = (await request(app).get('/api/v1/admin/matches').query({ categoryId }).set(headers)).body.data as Array<{ id: string; homeTeamId: string; awayTeamId: string }>;
    for (const match of groupMatches) {
      await request(app).post(`/api/v1/scorer/matches/${match.id}/walkover`).set(headers).send({ walkoverAgainstTeamId: match.awayTeamId, expectedRevision: 0 }).expect(200);
    }
    await request(app).post(`/api/v1/admin/categories/${categoryId}/standings/recompute`).set({ ...headers, 'Idempotency-Key': 'manual-standings' }).send({}).expect(200);
    await request(app).post(`/api/v1/admin/stages/${groupStageId}/complete`).set({ ...headers, 'Idempotency-Key': 'manual-group-complete' }).send({}).expect(200);
    await request(app).post(`/api/v1/admin/stages/${knockoutStageId}/activate`).set({ ...headers, 'Idempotency-Key': 'manual-ko-activate' }).send({}).expect(200);
    const winners = groupMatches.map((match) => match.homeTeamId);
    const generated = await request(app).post(`/api/v1/admin/stages/${knockoutStageId}/bracket/generate`).set({ ...headers, 'Idempotency-Key': 'manual-bracket' }).send({ seedingStrategy: 'MANUAL', manualPlacement: { 1: winners[1], 2: winners[0] } });
    expect(generated.status, JSON.stringify(generated.body)).toBe(200);
    const firstRound = (generated.body.data.bracket.slots as Array<{ roundNumber: number; slotIndex: number; teamId: string | null }>).filter((slot) => slot.roundNumber === 1).sort((a, b) => a.slotIndex - b.slotIndex);
    expect(firstRound.map((slot) => slot.teamId)).toEqual([winners[1], winners[0]]);

    // A scheduled knockout match must still satisfy the contract (timestamps as ISO-8601, not Postgres text).
    const finalMatch = (generated.body.data.matches as Array<{ id: string }>)[0]!;
    const scheduled = await request(app).patch(`/api/v1/admin/matches/${finalMatch.id}/schedule`).set(headers).send({ scheduledAt: '2026-10-01T09:30:00.000Z' }).expect(200);
    const bracketView = await request(app).get(`/api/v1/admin/categories/${categoryId}/bracket`).set(headers);
    expect(bracketView.status).toBe(200);
    const parsed = bracketViewSchema.safeParse(bracketView.body.data);
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
    expect(parsed.data?.matches.find((match) => match.id === finalMatch.id)?.scheduledAt).toBe('2026-10-01T09:30:00.000Z');
    await request(app).post(`/api/v1/scorer/matches/${finalMatch.id}/walkover`).set(headers).send({ walkoverAgainstTeamId: winners[0], expectedRevision: scheduled.body.data.revision }).expect(200);
    const detail = await request(app).get(`/api/v1/admin/matches/${finalMatch.id}`).set(headers);
    const parsedDetail = matchDetailSchema.safeParse(detail.body.data);
    expect(parsedDetail.success, JSON.stringify(parsedDetail.error?.issues)).toBe(true);
    const publicView = await request(app).get(`/api/v1/public/categories/${categoryId}/bracket`);
    expect(bracketViewSchema.safeParse(publicView.body.data).success).toBe(true);
  });

  it('serves organisers standings and bracket for an unpublished tournament while the public routes stay hidden', async () => {
    const admin = await seedMember('ADMIN', 'draft-standings-admin@example.test');
    const { token } = await login(admin.email, admin.password);
    const headers = bearer(token);
    const tournamentId = (await request(app).post('/api/v1/admin/tournaments').set(headers).send({ name: 'Draft Open', slug: 'draft-open', drawSeed: 3, communityId: admin.communityId })).body.data.id as string;
    const categoryId = (await request(app).post(`/api/v1/admin/tournaments/${tournamentId}/categories`).set(headers).send({ name: 'Draft Singles', code: 'DS', discipline: 'SINGLES', format: 'GROUP_KNOCKOUT', minTeams: 2, configuration: twoTeamConfiguration() })).body.data.id as string;

    const before = await request(app).get(`/api/v1/admin/categories/${categoryId}/standings`).set(headers);
    expect(before.status, JSON.stringify(before.body)).toBe(200);
    expect(before.body.data.tables).toEqual([]);
    await request(app).get(`/api/v1/public/categories/${categoryId}/standings`).expect(404);

    await connection.db.insert(teams).values(['Alpha', 'Bravo'].map((displayName, index) => ({ id: randomUUID(), categoryId, displayName, seed: index + 1 })));
    const stageRows = (await request(app).post(`/api/v1/admin/categories/${categoryId}/stages`).set({ ...headers, 'Idempotency-Key': 'draft-plan' }).send({})).body.data as Array<{ id: string; type: string }>;
    const groupStageId = stageRows.find((stage) => stage.type === 'GROUP')!.id;
    await request(app).post(`/api/v1/admin/stages/${groupStageId}/activate`).set({ ...headers, 'Idempotency-Key': 'draft-draw' }).send({}).expect(200);

    const after = await request(app).get(`/api/v1/admin/categories/${categoryId}/standings`).set(headers);
    expect(after.body.data.tables).toHaveLength(1);
    expect(after.body.data.tables[0].rows.every((row: { played: number }) => row.played === 0)).toBe(true);
    const bracket = await request(app).get(`/api/v1/admin/categories/${categoryId}/bracket`).set(headers);
    expect(bracket.status).toBe(404);
    expect(bracket.body.error.code).toBe('NOT_FOUND');

    const outsider = await seedMember('ADMIN', 'draft-standings-outsider@example.test');
    const outsiderToken = (await login(outsider.email, outsider.password)).token;
    await request(app).get(`/api/v1/admin/categories/${categoryId}/standings`).set(bearer(outsiderToken)).expect(403);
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

describe('knockout round scoring overrides (Phase 12.1)', () => {
  /** Groups disabled, four seeded teams, straight into a two-round knockout bracket. */
  function knockoutOnlyConfiguration(roundOverrides: Array<{ roundNumber: number; pointsToWin?: number; winBy?: number; maxPoints?: number | null; bestOf?: number }>) {
    return {
      ...DEFAULT_EXAMPLE_CONFIGURATION,
      format: 'SINGLE_ELIMINATION' as const,
      groupStage: { ...DEFAULT_EXAMPLE_CONFIGURATION.groupStage, enabled: false },
      knockout: {
        ...DEFAULT_EXAMPLE_CONFIGURATION.knockout,
        seedingStrategy: 'STANDARD_SEEDED' as const,
        roundOverrides,
      },
    };
  }

  async function buildTwoRoundBracket(headers: Record<string, string>, tournamentId: string, configuration: ReturnType<typeof knockoutOnlyConfiguration>) {
    const categoryResponse = await request(app).post(`/api/v1/admin/tournaments/${tournamentId}/categories`).set(headers).send({ name: 'Singles', code: 'S', discipline: 'SINGLES', format: 'SINGLE_ELIMINATION', minTeams: 4, configuration });
    expect(categoryResponse.status, JSON.stringify(categoryResponse.body)).toBe(201);
    const categoryId = categoryResponse.body.data.id as string;
    await connection.db.insert(teams).values(['Alpha', 'Bravo', 'Charlie', 'Delta'].map((displayName, index) => ({ id: randomUUID(), categoryId, displayName, seed: index + 1 })));
    await request(app).post(`/api/v1/admin/tournaments/${tournamentId}/publish`).set({ ...headers, 'Idempotency-Key': `publish-${categoryId}` }).send({}).expect(200);
    const stageRows = (await request(app).post(`/api/v1/admin/categories/${categoryId}/stages`).set({ ...headers, 'Idempotency-Key': `plan-${categoryId}` }).send({})).body.data as Array<{ id: string; type: string }>;
    const knockoutStageId = stageRows.find((stage) => stage.type === 'KNOCKOUT')!.id;
    await request(app).post(`/api/v1/admin/stages/${knockoutStageId}/activate`).set({ ...headers, 'Idempotency-Key': `activate-${categoryId}` }).send({}).expect(200);
    const generated = await request(app).post(`/api/v1/admin/stages/${knockoutStageId}/bracket/generate`).set({ ...headers, 'Idempotency-Key': `bracket-${categoryId}` }).send({});
    expect(generated.status, JSON.stringify(generated.body)).toBe(200);
    const allMatches = generated.body.data.matches as Array<{ id: string; roundNumber: number; homeTeamId: string | null; awayTeamId: string | null }>;
    const round1 = allMatches.filter((match) => match.roundNumber === 1);
    const final = allMatches.find((match) => match.roundNumber === 2)!;
    expect(round1).toHaveLength(2);
    expect(final).toBeDefined();
    return { categoryId, round1, final };
  }

  async function scoringRulesOf(headers: Record<string, string>, matchId: string) {
    const response = await request(app).get(`/api/v1/admin/matches/${matchId}`).set(headers);
    expect(response.status).toBe(200);
    return response.body.data.scoringRules as { pointsToWin: number; winBy: number; maxPoints: number | null; bestOf: number };
  }

  it('resolves category default → round override → match snapshot, with a partial override leaving unnamed fields at the default', async () => {
    const admin = await seedMember('ADMIN', 'round-override-admin@example.test');
    const { token } = await login(admin.email, admin.password);
    const headers = bearer(token);
    const tournamentId = (await request(app).post('/api/v1/admin/tournaments').set(headers).send({ name: 'Round Override Open', slug: `round-override-${randomUUID()}`, drawSeed: 11, communityId: admin.communityId })).body.data.id as string;

    // Only round 1 is overridden (pointsToWin only) — round 2 (the final) must fall
    // back to the category default untouched, and round 1's winBy/maxPoints/bestOf
    // must also fall back since the override only names pointsToWin.
    const configuration = knockoutOnlyConfiguration([{ roundNumber: 1, pointsToWin: 30 }]);
    const { round1, final } = await buildTwoRoundBracket(headers, tournamentId, configuration);

    for (const match of round1) {
      const rules = await scoringRulesOf(headers, match.id);
      expect(rules.pointsToWin).toBe(30);
      expect(rules.winBy).toBe(DEFAULT_EXAMPLE_CONFIGURATION.scoring.winBy);
      expect(rules.maxPoints).toBe(DEFAULT_EXAMPLE_CONFIGURATION.scoring.maxPoints);
      expect(rules.bestOf).toBe(DEFAULT_EXAMPLE_CONFIGURATION.scoring.bestOf);
    }
    const finalRulesBefore = await scoringRulesOf(headers, final.id);
    expect(finalRulesBefore.pointsToWin).toBe(DEFAULT_EXAMPLE_CONFIGURATION.scoring.pointsToWin);

    // Completing round 1 (which propagates winners into the final) must not touch
    // either match's already-frozen snapshot.
    for (const match of round1) {
      await request(app).post(`/api/v1/scorer/matches/${match.id}/walkover`).set(headers).send({ walkoverAgainstTeamId: match.awayTeamId, expectedRevision: 0 }).expect(200);
      const rulesAfter = await scoringRulesOf(headers, match.id);
      expect(rulesAfter.pointsToWin).toBe(30);
    }
    const finalRulesAfter = await scoringRulesOf(headers, final.id);
    expect(finalRulesAfter).toEqual(finalRulesBefore);
    const finalAfterPropagation = await request(app).get(`/api/v1/admin/matches/${final.id}`).set(headers);
    expect(finalAfterPropagation.body.data.homeTeamId).not.toBeNull();
    expect(finalAfterPropagation.body.data.awayTeamId).not.toBeNull();
  });

  it('applies different resolved rules to different rounds, and preserves them through a bracket recompute', async () => {
    const admin = await seedMember('ADMIN', 'round-override-recompute-admin@example.test');
    const { token } = await login(admin.email, admin.password);
    const headers = bearer(token);
    const tournamentId = (await request(app).post('/api/v1/admin/tournaments').set(headers).send({ name: 'Recompute Open', slug: `round-override-recompute-${randomUUID()}`, drawSeed: 12, communityId: admin.communityId })).body.data.id as string;

    const configuration = knockoutOnlyConfiguration([
      { roundNumber: 1, pointsToWin: 30 },
      { roundNumber: 2, pointsToWin: 42, maxPoints: null },
    ]);
    const { categoryId, round1, final } = await buildTwoRoundBracket(headers, tournamentId, configuration);

    for (const match of round1) expect((await scoringRulesOf(headers, match.id)).pointsToWin).toBe(30);
    const finalRulesBefore = await scoringRulesOf(headers, final.id);
    expect(finalRulesBefore.pointsToWin).toBe(42);
    expect(finalRulesBefore.maxPoints).toBeNull();

    for (const match of round1) {
      await request(app).post(`/api/v1/scorer/matches/${match.id}/walkover`).set(headers).send({ walkoverAgainstTeamId: match.awayTeamId, expectedRevision: 0 }).expect(200);
    }

    const bracketRow = (await connection.db.select().from(brackets).where(eq(brackets.categoryId, categoryId)))[0]!;
    const recomputed = await request(app).post(`/api/v1/admin/brackets/${bracketRow.id}/recompute`).set({ ...headers, 'Idempotency-Key': 'recompute-round-overrides' }).send({});
    expect(recomputed.status, JSON.stringify(recomputed.body)).toBe(200);

    for (const match of round1) expect((await scoringRulesOf(headers, match.id)).pointsToWin).toBe(30);
    const finalRulesAfterRecompute = await scoringRulesOf(headers, final.id);
    expect(finalRulesAfterRecompute).toEqual(finalRulesBefore);
  });

  it('rejects a round override whose effective rules are incoherent (cap below the overridden target)', async () => {
    const admin = await seedMember('ADMIN', 'round-override-invalid-admin@example.test');
    const { token } = await login(admin.email, admin.password);
    const headers = bearer(token);
    const tournamentId = (await request(app).post('/api/v1/admin/tournaments').set(headers).send({ name: 'Invalid Override Open', slug: `round-override-invalid-${randomUUID()}`, drawSeed: 13, communityId: admin.communityId })).body.data.id as string;

    // pointsToWin 42 with the category's default cap of 30 still in force is incoherent
    // — the *effective*, resolved rules must be validated, not the raw override alone.
    const configuration = knockoutOnlyConfiguration([{ roundNumber: 1, pointsToWin: 42 }]);
    const response = await request(app).post(`/api/v1/admin/tournaments/${tournamentId}/categories`).set(headers).send({ name: 'Singles', code: 'S', discipline: 'SINGLES', format: 'SINGLE_ELIMINATION', minTeams: 4, configuration });
    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe('INVALID_CONFIGURATION');
  });

  it('does not let a different community read or change another community’s round overrides', async () => {
    const owner = await seedMember('ADMIN', 'round-override-owner@example.test');
    const outsider = await seedMember('ADMIN', 'round-override-outsider@example.test');
    const ownerToken = (await login(owner.email, owner.password)).token;
    const outsiderToken = (await login(outsider.email, outsider.password)).token;
    const tournamentId = (await request(app).post('/api/v1/admin/tournaments').set(bearer(ownerToken)).send({ name: 'Private Overrides Open', slug: `round-override-private-${randomUUID()}`, drawSeed: 14, communityId: owner.communityId })).body.data.id as string;
    const configuration = knockoutOnlyConfiguration([{ roundNumber: 1, pointsToWin: 30 }]);
    const categoryId = (await request(app).post(`/api/v1/admin/tournaments/${tournamentId}/categories`).set(bearer(ownerToken)).send({ name: 'Singles', code: 'S', discipline: 'SINGLES', format: 'SINGLE_ELIMINATION', minTeams: 4, configuration })).body.data.id as string;

    const readForeign = await request(app).get(`/api/v1/admin/categories/${categoryId}/configuration`).set(bearer(outsiderToken));
    expect(readForeign.status).toBe(403);
    expect(readForeign.body.error.code).toBe('FORBIDDEN');

    const writeForeign = await request(app)
      .put(`/api/v1/admin/categories/${categoryId}/configuration`)
      .set(bearer(outsiderToken))
      .send({ configuration: knockoutOnlyConfiguration([{ roundNumber: 1, pointsToWin: 99 }]) });
    expect(writeForeign.status).toBe(403);
    expect(writeForeign.body.error.code).toBe('FORBIDDEN');

    // The owner's own community can still read its real configuration, untouched by the attempt.
    const ownRead = await request(app).get(`/api/v1/admin/categories/${categoryId}/configuration`).set(bearer(ownerToken));
    expect(ownRead.status).toBe(200);
    expect(ownRead.body.data.knockout.roundOverrides).toEqual([{ roundNumber: 1, pointsToWin: 30 }]);
  });
});

describe('category competition mode (Phase 12.2)', () => {
  async function openTournament(headers: Record<string, string>, communityId: string, name: string) {
    const response = await request(app).post('/api/v1/admin/tournaments').set(headers).send({ name, slug: `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${randomUUID()}`, communityId });
    return response.body.data.id as string;
  }

  it('defaults a new category to INDIVIDUAL and leaves singles/doubles registration working exactly as before', async () => {
    const admin = await seedMember('ADMIN', 'mode-default-admin@example.test');
    const { token } = await login(admin.email, admin.password);
    const headers = bearer(token);
    const tournamentId = await openTournament(headers, admin.communityId, 'Mode Default Open');

    // No competitionMode in the request body at all — existing callers (and TMS sync) are unaffected.
    const categoryResponse = await request(app).post(`/api/v1/admin/tournaments/${tournamentId}/categories`).set(headers).send({ name: 'Singles', code: 'S', discipline: 'SINGLES', minTeams: 2, configuration: twoTeamConfiguration() });
    expect(categoryResponse.status, JSON.stringify(categoryResponse.body)).toBe(201);
    expect(categoryResponse.body.data.competitionMode).toBe('INDIVIDUAL');
    const categoryId = categoryResponse.body.data.id as string;
    expect((await connection.db.select().from(tournamentCategories).where(eq(tournamentCategories.id, categoryId)))[0]?.competitionMode).toBe('INDIVIDUAL');

    const player = await request(app).post('/api/v1/admin/players').set(headers).send({ fullName: 'Player One', communityId: admin.communityId });
    const registration = await request(app).post(`/api/v1/admin/categories/${categoryId}/registrations`).set(headers).send({ playerOneId: player.body.data.id });
    expect(registration.status, JSON.stringify(registration.body)).toBe(201);
  });

  it('accepts an explicit TEAM category at creation but refuses registration with a clear Indonesian message', async () => {
    const admin = await seedMember('ADMIN', 'mode-team-admin@example.test');
    const { token } = await login(admin.email, admin.password);
    const headers = bearer(token);
    const tournamentId = await openTournament(headers, admin.communityId, 'Mode Team Open');

    const categoryResponse = await request(app).post(`/api/v1/admin/tournaments/${tournamentId}/categories`).set(headers).send({ name: 'Beregu', code: 'BR', discipline: 'DOUBLES', competitionMode: 'TEAM', rosterSize: 4, minTeams: 2, configuration: twoTeamConfiguration() });
    expect(categoryResponse.status, JSON.stringify(categoryResponse.body)).toBe(201);
    expect(categoryResponse.body.data.competitionMode).toBe('TEAM');
    const categoryId = categoryResponse.body.data.id as string;

    const player = await request(app).post('/api/v1/admin/players').set(headers).send({ fullName: 'Pemain Satu', communityId: admin.communityId });
    const registration = await request(app).post(`/api/v1/admin/categories/${categoryId}/registrations`).set(headers).send({ playerOneId: player.body.data.id });
    expect(registration.status, JSON.stringify(registration.body)).toBe(400);
    expect(registration.body.error).toMatchObject({ code: 'VALIDATION_FAILED', message: expect.stringContaining('skuad tim') });
  });

  it('requires relay checkpoints before a group draw', async () => {
    const admin = await seedMember('ADMIN', 'mode-team-draw-admin@example.test');
    const { token } = await login(admin.email, admin.password);
    const headers = bearer(token);
    const tournamentId = await openTournament(headers, admin.communityId, 'Mode Team Draw Open');

    const categoryResponse = await request(app).post(`/api/v1/admin/tournaments/${tournamentId}/categories`).set(headers).send({ name: 'Beregu', code: 'BR', discipline: 'DOUBLES', competitionMode: 'TEAM', teamMatchFormat: 'RELAY', rosterSize: 4, minTeams: 2, configuration: twoTeamConfiguration() });
    const categoryId = categoryResponse.body.data.id as string;
    // Teams planted directly: registration itself is already refused for TEAM categories.
    await connection.db.insert(teams).values(['Alpha', 'Bravo'].map((displayName) => ({ id: randomUUID(), categoryId, displayName })));
    const stageRows = (await request(app).post(`/api/v1/admin/categories/${categoryId}/stages`).set({ ...headers, 'Idempotency-Key': `plan-${categoryId}` }).send({})).body.data as Array<{ id: string; type: string }>;
    const groupStageId = stageRows.find((stage) => stage.type === 'GROUP')!.id;
    const activated = await request(app).post(`/api/v1/admin/stages/${groupStageId}/activate`).set({ ...headers, 'Idempotency-Key': `activate-${categoryId}` }).send({});
    expect(activated.status, JSON.stringify(activated.body)).toBe(422);
    expect(activated.body.error.code).toBe('INVALID_CONFIGURATION');
  });

  it('requires relay checkpoints before knockout activation and generation', async () => {
    const admin = await seedMember('ADMIN', 'mode-team-bracket-admin@example.test');
    const { token } = await login(admin.email, admin.password);
    const headers = bearer(token);
    const tournamentId = await openTournament(headers, admin.communityId, 'Mode Team Bracket Open');

    const knockoutOnly = { ...DEFAULT_EXAMPLE_CONFIGURATION, format: 'SINGLE_ELIMINATION' as const, groupStage: { ...DEFAULT_EXAMPLE_CONFIGURATION.groupStage, enabled: false } };
    const categoryResponse = await request(app).post(`/api/v1/admin/tournaments/${tournamentId}/categories`).set(headers).send({ name: 'Beregu', code: 'BR', discipline: 'DOUBLES', competitionMode: 'TEAM', teamMatchFormat: 'RELAY', rosterSize: 4, format: 'SINGLE_ELIMINATION', minTeams: 2, configuration: knockoutOnly });
    const categoryId = categoryResponse.body.data.id as string;
    await connection.db.insert(teams).values(['Alpha', 'Bravo'].map((displayName, index) => ({ id: randomUUID(), categoryId, displayName, seed: index + 1 })));
    const stageRows = (await request(app).post(`/api/v1/admin/categories/${categoryId}/stages`).set({ ...headers, 'Idempotency-Key': `plan-${categoryId}` }).send({})).body.data as Array<{ id: string; type: string }>;
    const knockoutStageId = stageRows.find((stage) => stage.type === 'KNOCKOUT')!.id;
    // Both operations reject an unconfigured relay before changing stage state.
    await request(app).post(`/api/v1/admin/stages/${knockoutStageId}/activate`).set({ ...headers, 'Idempotency-Key': `activate-${categoryId}` }).send({}).expect(422);
    const generated = await request(app).post(`/api/v1/admin/stages/${knockoutStageId}/bracket/generate`).set({ ...headers, 'Idempotency-Key': `bracket-${categoryId}` }).send({});
    expect(generated.status, JSON.stringify(generated.body)).toBe(422);
    expect(generated.body.error.code).toBe('INVALID_CONFIGURATION');
  });
});

describe('team roster registration (Phase 12.3)', () => {
  async function teamCategory(headers: Record<string, string>, communityId: string, name: string, rosterSize = 4, maxTeams?: number) {
    const tournamentResponse = await request(app).post('/api/v1/admin/tournaments').set(headers).send({ name, slug: `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${randomUUID()}`, communityId });
    const tournamentId = tournamentResponse.body.data.id as string;
    const categoryResponse = await request(app).post(`/api/v1/admin/tournaments/${tournamentId}/categories`).set(headers).send({
      name: 'Beregu', code: `BR${randomUUID().slice(0, 4).toUpperCase()}`, discipline: 'DOUBLES', competitionMode: 'TEAM', rosterSize,
      minTeams: 2, ...(maxTeams === undefined ? {} : { maxTeams }), configuration: twoTeamConfiguration(),
    });
    return { tournamentId, categoryId: categoryResponse.body.data.id as string };
  }

  async function createPlayers(headers: Record<string, string>, communityId: string, names: string[]) {
    const ids: string[] = [];
    for (const fullName of names) {
      const response = await request(app).post('/api/v1/admin/players').set(headers).send({ fullName, communityId });
      ids.push(response.body.data.id as string);
    }
    return ids;
  }

  it('registers a squad, lists it with its roster, and rejects a wrong-sized squad', async () => {
    const admin = await seedMember('ADMIN', 'roster-admin@example.test');
    const { token } = await login(admin.email, admin.password);
    const headers = bearer(token);
    const { categoryId } = await teamCategory(headers, admin.communityId, 'Roster Open', 4);
    const playerIds = await createPlayers(headers, admin.communityId, ['Budi', 'Andi', 'Citra', 'Dewi']);

    const tooFew = await request(app).post(`/api/v1/admin/categories/${categoryId}/teams`).set(headers).send({ displayName: 'Garuda A', playerIds: playerIds.slice(0, 3) });
    expect(tooFew.status, JSON.stringify(tooFew.body)).toBe(400);
    expect(tooFew.body.error).toMatchObject({ code: 'VALIDATION_FAILED', message: expect.stringContaining('tepat 4 pemain') });

    const created = await request(app).post(`/api/v1/admin/categories/${categoryId}/teams`).set(headers).send({ displayName: 'Garuda A', clubName: 'PB Garuda', playerIds });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.data).toMatchObject({ displayName: 'Garuda A', clubName: 'PB Garuda', members: [] });
    expect(created.body.data.roster).toHaveLength(4);
    expect(created.body.data.roster.map((entry: { position: number; player: { fullName: string } }) => [entry.position, entry.player.fullName])).toEqual([[1, 'Budi'], [2, 'Andi'], [3, 'Citra'], [4, 'Dewi']]);
    const teamId = created.body.data.id as string;

    const listed = await request(app).get(`/api/v1/admin/categories/${categoryId}/teams`).set(headers);
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    const row = listed.body.data.find((team: { id: string }) => team.id === teamId);
    expect(row.roster).toHaveLength(4);
    expect(row.members).toEqual([]);
  });

  it('rejects a squad sharing a player already rostered elsewhere in the same category', async () => {
    const admin = await seedMember('ADMIN', 'roster-dup-admin@example.test');
    const { token } = await login(admin.email, admin.password);
    const headers = bearer(token);
    const { categoryId } = await teamCategory(headers, admin.communityId, 'Roster Dup Open', 2);
    const [a, b, c] = await createPlayers(headers, admin.communityId, ['Eko', 'Fitri', 'Gita']);

    const first = await request(app).post(`/api/v1/admin/categories/${categoryId}/teams`).set(headers).send({ displayName: 'Squad A', playerIds: [a, b] });
    expect(first.status, JSON.stringify(first.body)).toBe(201);

    const second = await request(app).post(`/api/v1/admin/categories/${categoryId}/teams`).set(headers).send({ displayName: 'Squad B', playerIds: [a, c] });
    expect(second.status, JSON.stringify(second.body)).toBe(400);
    expect(second.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('refuses a new squad once the category reaches its maximum team count', async () => {
    const admin = await seedMember('ADMIN', 'roster-cap-admin@example.test');
    const { token } = await login(admin.email, admin.password);
    const headers = bearer(token);
    const { categoryId } = await teamCategory(headers, admin.communityId, 'Roster Cap Open', 2, 2);
    const [a, b, c, d, e, f] = await createPlayers(headers, admin.communityId, ['Hadi', 'Indra', 'Joko', 'Kiki', 'Lutfi', 'Maya']);

    const first = await request(app).post(`/api/v1/admin/categories/${categoryId}/teams`).set(headers).send({ displayName: 'Squad A', playerIds: [a, b] });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const second = await request(app).post(`/api/v1/admin/categories/${categoryId}/teams`).set(headers).send({ displayName: 'Squad B', playerIds: [c, d] });
    expect(second.status, JSON.stringify(second.body)).toBe(201);

    const third = await request(app).post(`/api/v1/admin/categories/${categoryId}/teams`).set(headers).send({ displayName: 'Squad C', playerIds: [e, f] });
    expect(third.status, JSON.stringify(third.body)).toBe(409);
    expect(third.body.error).toMatchObject({ code: 'INVALID_TEAM_STATE', message: expect.stringContaining('maksimal') });
  });

  it('replaces a squad roster wholesale', async () => {
    const admin = await seedMember('ADMIN', 'roster-replace-admin@example.test');
    const { token } = await login(admin.email, admin.password);
    const headers = bearer(token);
    const { categoryId } = await teamCategory(headers, admin.communityId, 'Roster Replace Open', 2);
    const [a, b, c] = await createPlayers(headers, admin.communityId, ['Lina', 'Made', 'Nia']);

    const created = await request(app).post(`/api/v1/admin/categories/${categoryId}/teams`).set(headers).send({ displayName: 'Squad A', playerIds: [a, b] });
    const teamId = created.body.data.id as string;

    const replaced = await request(app).put(`/api/v1/admin/teams/${teamId}/roster`).set(headers).send({ playerIds: [a, c] });
    expect(replaced.status, JSON.stringify(replaced.body)).toBe(200);
    expect(replaced.body.data.roster.map((entry: { player: { fullName: string } }) => entry.player.fullName)).toEqual(['Lina', 'Nia']);
  });

  it('refuses team-roster registration for an INDIVIDUAL category', async () => {
    const admin = await seedMember('ADMIN', 'roster-individual-admin@example.test');
    const { token } = await login(admin.email, admin.password);
    const headers = bearer(token);
    const tournamentId = (await request(app).post('/api/v1/admin/tournaments').set(headers).send({ name: 'Individual Open', slug: `individual-open-${randomUUID()}`, communityId: admin.communityId })).body.data.id as string;
    const categoryResponse = await request(app).post(`/api/v1/admin/tournaments/${tournamentId}/categories`).set(headers).send({ name: 'Singles', code: 'S', discipline: 'SINGLES', minTeams: 2, configuration: twoTeamConfiguration() });
    const categoryId = categoryResponse.body.data.id as string;
    const [a, b] = await createPlayers(headers, admin.communityId, ['Oscar', 'Putu']);

    const response = await request(app).post(`/api/v1/admin/categories/${categoryId}/teams`).set(headers).send({ displayName: 'Squad A', playerIds: [a, b] });
    expect(response.status, JSON.stringify(response.body)).toBe(400);
    expect(response.body.error).toMatchObject({ code: 'VALIDATION_FAILED', message: expect.stringContaining('bukan kategori beregu') });
  });

  it('keeps one community from registering or replacing a squad in another community\'s category', async () => {
    const owner = await seedMember('OWNER', 'roster-owner@example.test');
    const outsider = await seedMember('ADMIN', 'roster-outsider@example.test');
    const { token: ownerToken } = await login(owner.email, owner.password);
    const { token: outsiderToken } = await login(outsider.email, outsider.password);
    const ownerHeaders = bearer(ownerToken);
    const { categoryId } = await teamCategory(ownerHeaders, owner.communityId, 'Roster Tenant Open', 2);
    const [a, b, c] = await createPlayers(ownerHeaders, owner.communityId, ['Qori', 'Rudi', 'Sari']);

    const blocked = await request(app).post(`/api/v1/admin/categories/${categoryId}/teams`).set(bearer(outsiderToken)).send({ displayName: 'Intruder', playerIds: [a, b] });
    expect(blocked.status).toBe(403);

    const created = await request(app).post(`/api/v1/admin/categories/${categoryId}/teams`).set(ownerHeaders).send({ displayName: 'Squad A', playerIds: [a, b] });
    const teamId = created.body.data.id as string;
    const blockedReplace = await request(app).put(`/api/v1/admin/teams/${teamId}/roster`).set(bearer(outsiderToken)).send({ playerIds: [a, c] });
    expect(blockedReplace.status).toBe(403);
  });
});

// Each tie test builds a squad, a stage and a bracket through the API, which runs close to vitest's 5s default.
describe('TEAM NORMAL ties (Phase 12.5)', { timeout: 30_000 }, () => {
  type MatchRow = {
    id: string; kind: string; status: string; resultType: string | null; parentMatchId: string | null; groupId: string | null;
    bracketSlotId: string | null; roundNumber: number; rubberNumber: number | null; rubberDiscipline: string | null;
    homeTeamId: string | null; awayTeamId: string | null; winnerTeamId: string | null; homeSetsWon: number; awaySetsWon: number;
    homeRubbersWon: number; awayRubbersWon: number; revision: number; homeLineup?: string[] | null; awayLineup?: string[] | null;
  };
  type Squad = { id: string; playerIds: string[] };
  const THREE_RUBBERS = [{ discipline: 'SINGLES' }, { discipline: 'DOUBLES' }, { discipline: 'SINGLES' }];
  const knockoutOnly = {
    ...DEFAULT_EXAMPLE_CONFIGURATION,
    format: 'SINGLE_ELIMINATION' as const,
    groupStage: { ...DEFAULT_EXAMPLE_CONFIGURATION.groupStage, enabled: false },
    knockout: { ...DEFAULT_EXAMPLE_CONFIGURATION.knockout, seedingStrategy: 'STANDARD_SEEDED' as const },
  };

  async function organiser(email: string) {
    const owner = await seedMember('OWNER', email);
    const { token } = await login(owner.email, owner.password);
    return { headers: bearer(token), communityId: owner.communityId, userId: owner.id };
  }

  async function teamNormalCategory(headers: Record<string, string>, communityId: string, options: { squads: number; knockout?: boolean; tieRubbers?: unknown[] | null }) {
    const tournamentId = (await request(app).post('/api/v1/admin/tournaments').set(headers).send({ name: 'Liga Beregu', slug: `liga-beregu-${randomUUID()}`, drawSeed: 5, communityId })).body.data.id as string;
    const category = await request(app).post(`/api/v1/admin/tournaments/${tournamentId}/categories`).set(headers).send({
      name: 'Beregu Putra', code: 'BRP', discipline: 'DOUBLES', competitionMode: 'TEAM', rosterSize: 4, minTeams: 2,
      ...(options.knockout === true ? { format: 'SINGLE_ELIMINATION', configuration: knockoutOnly } : { configuration: twoTeamConfiguration() }),
      ...(options.tieRubbers === null ? {} : { tieRubbers: options.tieRubbers ?? THREE_RUBBERS }),
    });
    expect(category.status, JSON.stringify(category.body)).toBe(201);
    const categoryId = category.body.data.id as string;
    const squads: Squad[] = [];
    for (let index = 0; index < options.squads; index += 1) {
      const playerIds: string[] = [];
      for (let slot = 0; slot < 4; slot += 1) {
        playerIds.push((await request(app).post('/api/v1/admin/players').set(headers).send({ fullName: `Skuad ${index} Pemain ${slot}`, communityId })).body.data.id as string);
      }
      const team = await request(app).post(`/api/v1/admin/categories/${categoryId}/teams`).set(headers).send({ displayName: `Skuad ${index}`, playerIds, ...(options.knockout === true ? { seed: index + 1 } : {}) });
      expect(team.status, JSON.stringify(team.body)).toBe(201);
      squads.push({ id: team.body.data.id as string, playerIds });
    }
    return { tournamentId, categoryId, squads };
  }

  async function planStages(headers: Record<string, string>, categoryId: string) {
    return (await request(app).post(`/api/v1/admin/categories/${categoryId}/stages`).set(headers).send({})).body.data as Array<{ id: string; type: string }>;
  }

  async function bracketOf(headers: Record<string, string>, tournamentId: string, categoryId: string) {
    await request(app).post(`/api/v1/admin/tournaments/${tournamentId}/publish`).set(headers).send({}).expect(200);
    const knockout = (await planStages(headers, categoryId)).find((stage) => stage.type === 'KNOCKOUT')!;
    await request(app).post(`/api/v1/admin/stages/${knockout.id}/activate`).set(headers).send({}).expect(200);
    const generated = await request(app).post(`/api/v1/admin/stages/${knockout.id}/bracket/generate`).set(headers).send({});
    expect(generated.status, JSON.stringify(generated.body)).toBe(200);
    return generated.body.data.matches as MatchRow[];
  }

  async function matchOf(headers: Record<string, string>, id: string) {
    const response = await request(app).get(`/api/v1/admin/matches/${id}`).set(headers);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    return response.body.data as MatchRow;
  }

  async function rubbersOf(headers: Record<string, string>, tieId: string) {
    return (await request(app).get('/api/v1/admin/matches').query({ parentMatchId: tieId }).set(headers)).body.data as MatchRow[];
  }

  function setLineup(headers: Record<string, string>, rubberId: string, homePlayerIds: string[], awayPlayerIds: string[]) {
    return request(app).put(`/api/v1/admin/matches/${rubberId}/lineup`).set(headers).send({ homePlayerIds, awayPlayerIds });
  }

  async function scorer(headers: Record<string, string>, method: 'post' | 'patch', path: string, body: Record<string, unknown>, expected = 200) {
    const response = await request(app)[method](`/api/v1/scorer/matches/${path}`).set(headers).send(body);
    expect(response.status, JSON.stringify(response.body)).toBe(expected);
    return response.body.data as MatchRow;
  }

  /** Plays a rubber to the end of set 2 at 21-10 for `winner`, completing it unless asked not to. */
  async function playRubber(headers: Record<string, string>, id: string, winner: 'HOME' | 'AWAY', finish = true) {
    const score = winner === 'HOME' ? { homeScore: 21, awayScore: 10 } : { homeScore: 10, awayScore: 21 };
    let match = await matchOf(headers, id);
    if (match.status !== 'IN_PROGRESS') match = await scorer(headers, 'post', `${id}/start`, { expectedRevision: match.revision });
    match = await scorer(headers, 'patch', `${id}/sets/1`, { ...score, expectedRevision: match.revision });
    match = await scorer(headers, 'post', `${id}/sets/1/complete`, { expectedRevision: match.revision });
    match = await scorer(headers, 'post', `${id}/sets`, { expectedRevision: match.revision });
    match = await scorer(headers, 'patch', `${id}/sets/2`, { ...score, expectedRevision: match.revision });
    if (finish) match = await scorer(headers, 'post', `${id}/sets/2/complete`, { expectedRevision: match.revision });
    return match;
  }

  /** Rubber 1 singles, rubber 2 doubles, rubber 3 singles — four different players a side. */
  async function lineUpDistinct(headers: Record<string, string>, rubbers: MatchRow[], home: Squad, away: Squad) {
    const picks = [[0], [1, 2], [3]];
    for (const [index, rubber] of rubbers.entries()) {
      const slots = picks[index]!;
      const response = await setLineup(headers, rubber.id, slots.map((slot) => home.playerIds[slot]!), slots.map((slot) => away.playerIds[slot]!));
      expect(response.status, JSON.stringify(response.body)).toBe(200);
    }
  }

  it('expands each group fixture into a tie of rubbers once rubbers are configured, and freezes the roster', async () => {
    const { headers, communityId } = await organiser('ties-groups@example.test');
    const { categoryId, squads } = await teamNormalCategory(headers, communityId, { squads: 2, tieRubbers: null });
    const group = (await planStages(headers, categoryId)).find((stage) => stage.type === 'GROUP')!;

    const unconfigured = await request(app).post(`/api/v1/admin/stages/${group.id}/activate`).set(headers).send({});
    expect(unconfigured.status).toBe(422);
    expect(unconfigured.body.error).toMatchObject({ code: 'INVALID_CONFIGURATION', message: expect.stringContaining('susunan partai') });
    const even = await request(app).patch(`/api/v1/admin/categories/${categoryId}`).set(headers).send({ tieRubbers: THREE_RUBBERS.slice(0, 2) });
    expect(even.status).toBe(400);
    const configured = await request(app).patch(`/api/v1/admin/categories/${categoryId}`).set(headers).send({ tieRubbers: THREE_RUBBERS });
    expect(configured.status, JSON.stringify(configured.body)).toBe(200);
    expect(configured.body.data).toMatchObject({ teamMatchFormat: 'NORMAL', tieRubbers: THREE_RUBBERS });
    await request(app).post(`/api/v1/admin/stages/${group.id}/activate`).set(headers).send({}).expect(200);

    // Fixture lists show the tie alone; its rubbers are asked for explicitly.
    const fixtures = (await request(app).get('/api/v1/admin/matches').query({ categoryId }).set(headers)).body.data as MatchRow[];
    expect(fixtures).toHaveLength(1);
    const tie = fixtures[0]!;
    expect(tie).toMatchObject({ kind: 'TIE', parentMatchId: null, homeRubbersWon: 0, awayRubbersWon: 0, homeSetsWon: 0 });
    expect(tie.groupId).not.toBeNull();
    const rubbers = await rubbersOf(headers, tie.id);
    expect(rubbers.map((rubber) => [rubber.kind, rubber.rubberNumber, rubber.rubberDiscipline, rubber.groupId, rubber.bracketSlotId])).toEqual([
      ['RUBBER', 1, 'SINGLES', null, null], ['RUBBER', 2, 'DOUBLES', null, null], ['RUBBER', 3, 'SINGLES', null, null],
    ]);
    expect(rubbers.every((rubber) => rubber.homeTeamId === tie.homeTeamId && rubber.awayTeamId === tie.awayTeamId && rubber.parentMatchId === tie.id)).toBe(true);

    // The tie is played through its rubbers only.
    const direct = await request(app).post(`/api/v1/scorer/matches/${tie.id}/start`).set(headers).send({ expectedRevision: tie.revision });
    expect(direct.status).toBe(409);
    expect(direct.body.error.code).toBe('INVALID_MATCH_TRANSITION');
    // Lineups come from the roster, so the roster and the rubber list are frozen now.
    const roster = await request(app).put(`/api/v1/admin/teams/${squads[0]!.id}/roster`).set(headers).send({ playerIds: squads[0]!.playerIds });
    expect(roster.status).toBe(409);
    expect(roster.body.error.code).toBe('INVALID_TEAM_STATE');
    expect((await request(app).patch(`/api/v1/admin/categories/${categoryId}`).set(headers).send({ tieRubbers: [{ discipline: 'SINGLES' }] })).status).toBe(409);
  });

  it('validates lineups, keeps a player off two live rubbers, decides on a majority, and scores standings in games', async () => {
    const { headers, communityId } = await organiser('ties-play@example.test');
    const { categoryId, squads } = await teamNormalCategory(headers, communityId, { squads: 2 });
    const group = (await planStages(headers, categoryId)).find((stage) => stage.type === 'GROUP')!;
    await request(app).post(`/api/v1/admin/stages/${group.id}/activate`).set(headers).send({}).expect(200);
    const tie = ((await request(app).get('/api/v1/admin/matches').query({ categoryId }).set(headers)).body.data as MatchRow[])[0]!;
    const home = squads.find((squad) => squad.id === tie.homeTeamId)!;
    const away = squads.find((squad) => squad.id === tie.awayTeamId)!;
    const [singles, doubles, lastSingles] = await rubbersOf(headers, tie.id);

    // A lineup fits the rubber's discipline and the squad's own roster.
    const tooFew = await setLineup(headers, doubles!.id, [home.playerIds[0]!], [away.playerIds[0]!, away.playerIds[1]!]);
    expect(tooFew.status).toBe(422);
    expect(tooFew.body.error.code).toBe('INVALID_LINEUP');
    const borrowed = await setLineup(headers, singles!.id, [away.playerIds[0]!], [away.playerIds[1]!]);
    expect(borrowed.status).toBe(422);
    expect(borrowed.body.error).toMatchObject({ code: 'INVALID_LINEUP', message: expect.stringContaining('skuad') });
    const unpicked = await request(app).post(`/api/v1/scorer/matches/${singles!.id}/start`).set(headers).send({ expectedRevision: singles!.revision });
    expect(unpicked.status).toBe(422);
    expect(unpicked.body.error.code).toBe('INVALID_LINEUP');

    // The same player may be fielded in two rubbers, but never in two at once.
    await setLineup(headers, singles!.id, [home.playerIds[0]!], [away.playerIds[0]!]).expect(200);
    await setLineup(headers, doubles!.id, [home.playerIds[0]!, home.playerIds[1]!], [away.playerIds[1]!, away.playerIds[2]!]).expect(200);
    await setLineup(headers, lastSingles!.id, [home.playerIds[3]!], [away.playerIds[3]!]).expect(200);
    const live = await scorer(headers, 'post', `${singles!.id}/start`, { expectedRevision: (await matchOf(headers, singles!.id)).revision });
    expect(live.status).toBe('IN_PROGRESS');
    expect((await matchOf(headers, tie.id)).status).toBe('IN_PROGRESS');
    const clash = await request(app).post(`/api/v1/scorer/matches/${doubles!.id}/start`).set(headers).send({ expectedRevision: (await matchOf(headers, doubles!.id)).revision });
    expect(clash.status).toBe(409);
    expect(clash.body.error.code).toBe('TEAM_ALREADY_PLAYING');

    await playRubber(headers, singles!.id, 'HOME');
    expect(await matchOf(headers, tie.id)).toMatchObject({ status: 'IN_PROGRESS', homeRubbersWon: 1, awayRubbersWon: 0, winnerTeamId: null });
    await playRubber(headers, doubles!.id, 'HOME');

    // Two of three is a majority: the tie is decided and the dead rubber is not played.
    const decided = await matchOf(headers, tie.id);
    expect(decided).toMatchObject({ status: 'COMPLETED', resultType: 'NORMAL', winnerTeamId: home.id, homeRubbersWon: 2, awayRubbersWon: 0, homeSetsWon: 0, awaySetsWon: 0 });
    expect((await matchOf(headers, lastSingles!.id)).status).toBe('CANCELLED');

    // Standings take the win from the tie and games/points from real rubber games.
    const standings = (await request(app).get(`/api/v1/admin/categories/${categoryId}/standings`).set(headers)).body.data;
    const rows = standings.tables[0].rows as Array<{ teamId: string; played: number; wins: number; setsWon: number; setsLost: number; pointsFor: number; pointsAgainst: number }>;
    expect(rows.find((row) => row.teamId === home.id)).toMatchObject({ played: 1, wins: 1, setsWon: 4, setsLost: 0, pointsFor: 84, pointsAgainst: 40 });
    expect(rows.find((row) => row.teamId === away.id)).toMatchObject({ played: 1, wins: 0, setsWon: 0, setsLost: 4 });

    // A decided tie freezes its rubbers' results.
    const reopen = await request(app).post(`/api/v1/admin/matches/${singles!.id}/reopen`).set(headers).send({ reason: 'Salah catat skor partai pertama' });
    expect(reopen.status).toBe(409);
    const correct = await request(app).post(`/api/v1/admin/matches/${singles!.id}/correct`).set(headers).send({ reason: 'Salah catat skor partai pertama', resultType: 'NORMAL', sets: [{ setNumber: 1, homeScore: 10, awayScore: 21 }, { setNumber: 2, homeScore: 10, awayScore: 21 }] });
    expect(correct.status).toBe(409);
    expect((await request(app).post(`/api/v1/admin/matches/${tie.id}/correct`).set(headers).send({ reason: 'Koreksi langsung di pertandingan beregu', resultType: 'NORMAL', sets: [] })).status).toBe(409);
  });

  it('advances only the decided tie, exactly once, and fills the next tie and its rubbers', async () => {
    const { headers, communityId } = await organiser('ties-bracket@example.test');
    const { tournamentId, categoryId, squads } = await teamNormalCategory(headers, communityId, { squads: 4, knockout: true });
    const bracketMatches = await bracketOf(headers, tournamentId, categoryId);
    // The bracket holds ties only; rubbers occupy no slot.
    expect(bracketMatches).toHaveLength(3);
    expect(bracketMatches.every((match) => match.kind === 'TIE')).toBe(true);
    const tie = bracketMatches.find((match) => match.roundNumber === 1 && match.homeTeamId === squads[0]!.id)!;
    const final = bracketMatches.find((match) => match.roundNumber === 2)!;
    expect(final).toMatchObject({ homeTeamId: null, awayTeamId: null });
    expect((await rubbersOf(headers, final.id)).every((rubber) => rubber.homeTeamId === null && rubber.awayTeamId === null)).toBe(true);

    const home = squads.find((squad) => squad.id === tie.homeTeamId)!;
    const away = squads.find((squad) => squad.id === tie.awayTeamId)!;
    const rubbers = await rubbersOf(headers, tie.id);
    await lineUpDistinct(headers, rubbers, home, away);
    // Rubber 3 is already on court when the tie is decided: it may still be finished.
    await playRubber(headers, rubbers[2]!.id, 'AWAY', false);
    await playRubber(headers, rubbers[0]!.id, 'HOME');
    expect((await matchOf(headers, final.id)).homeTeamId).toBeNull();
    await playRubber(headers, rubbers[1]!.id, 'HOME');

    const advanced = await matchOf(headers, final.id);
    expect(advanced.homeTeamId).toBe(home.id);
    expect((await rubbersOf(headers, final.id)).every((rubber) => rubber.homeTeamId === home.id)).toBe(true);
    expect((await matchOf(headers, rubbers[2]!.id)).status).toBe('IN_PROGRESS');

    // Finishing the dead rubber updates the tally but cannot move the bracket again.
    const finished = await scorer(headers, 'post', `${rubbers[2]!.id}/sets/2/complete`, { expectedRevision: (await matchOf(headers, rubbers[2]!.id)).revision });
    expect(finished.status).toBe('COMPLETED');
    expect(await matchOf(headers, tie.id)).toMatchObject({ status: 'COMPLETED', winnerTeamId: home.id, homeRubbersWon: 2, awayRubbersWon: 1 });
    expect((await matchOf(headers, final.id)).homeTeamId).toBe(home.id);
    // The public projection holds the same fixtures only, and parses against the contract.
    const publicBracket = await request(app).get(`/api/v1/public/categories/${categoryId}/bracket`);
    expect(publicBracket.status, JSON.stringify(publicBracket.body)).toBe(200);
    expect(bracketViewSchema.safeParse(publicBracket.body.data).success).toBe(true);
    expect(publicBracket.body.data.matches.every((match: MatchRow) => match.kind === 'TIE')).toBe(true);
    const bracket = (await request(app).get(`/api/v1/admin/categories/${categoryId}/bracket`).set(headers)).body.data;
    expect(bracket.matches).toHaveLength(3);
    expect(bracket.bracket.slots.filter((slot: { teamId: string | null }) => slot.teamId === home.id)).toHaveLength(2);
  });

  it('completes a tie exactly once when its deciding rubbers finish at the same moment', async () => {
    const { headers, communityId } = await organiser('ties-race@example.test');
    const { tournamentId, categoryId, squads } = await teamNormalCategory(headers, communityId, { squads: 4, knockout: true });
    const bracketMatches = await bracketOf(headers, tournamentId, categoryId);
    const tie = bracketMatches.find((match) => match.roundNumber === 1 && match.homeTeamId === squads[0]!.id)!;
    const final = bracketMatches.find((match) => match.roundNumber === 2)!;
    const home = squads.find((squad) => squad.id === tie.homeTeamId)!;
    const away = squads.find((squad) => squad.id === tie.awayTeamId)!;
    const rubbers = await rubbersOf(headers, tie.id);
    await lineUpDistinct(headers, rubbers, home, away);
    await playRubber(headers, rubbers[0]!.id, 'HOME');
    const second = await playRubber(headers, rubbers[1]!.id, 'HOME', false);
    const third = await playRubber(headers, rubbers[2]!.id, 'HOME', false);

    // Either completion alone decides the tie; both race to do it.
    const results = await Promise.all([
      request(app).post(`/api/v1/scorer/matches/${second.id}/sets/2/complete`).set(headers).send({ expectedRevision: second.revision }),
      request(app).post(`/api/v1/scorer/matches/${third.id}/sets/2/complete`).set(headers).send({ expectedRevision: third.revision }),
    ]);
    expect(results.map((result) => result.status)).toEqual([200, 200]);
    expect(await matchOf(headers, tie.id)).toMatchObject({ status: 'COMPLETED', winnerTeamId: home.id, homeRubbersWon: 3, awayRubbersWon: 0 });
    expect((await matchOf(headers, final.id)).homeTeamId).toBe(home.id);
    const audit = await connection.db.select().from(matches).where(eq(matches.id, tie.id));
    expect(audit[0]?.completedAt).not.toBeNull();
  });

  it('forfeits a withdrawing squad\'s tie and cancels the rubbers it would have played', async () => {
    const { headers, communityId } = await organiser('ties-withdraw@example.test');
    const { categoryId, squads } = await teamNormalCategory(headers, communityId, { squads: 2 });
    const group = (await planStages(headers, categoryId)).find((stage) => stage.type === 'GROUP')!;
    await request(app).post(`/api/v1/admin/stages/${group.id}/activate`).set(headers).send({}).expect(200);
    const tie = ((await request(app).get('/api/v1/admin/matches').query({ categoryId }).set(headers)).body.data as MatchRow[])[0]!;
    const home = squads.find((squad) => squad.id === tie.homeTeamId)!;
    const away = squads.find((squad) => squad.id === tie.awayTeamId)!;
    const rubbers = await rubbersOf(headers, tie.id);
    await lineUpDistinct(headers, rubbers, home, away);
    await playRubber(headers, rubbers[0]!.id, 'AWAY');

    await request(app).post(`/api/v1/admin/teams/${away.id}/withdraw`).set(headers).send({ reason: 'Skuad mengundurkan diri sebelum partai kedua' }).expect(200);
    expect(await matchOf(headers, tie.id)).toMatchObject({ status: 'COMPLETED', resultType: 'WALKOVER', winnerTeamId: home.id, awayRubbersWon: 1 });
    expect((await rubbersOf(headers, tie.id)).map((rubber) => rubber.status)).toEqual(['COMPLETED', 'CANCELLED', 'CANCELLED']);
    // The walkover credits the win only — no synthetic games derived from rubber rules.
    const rows = (await request(app).get(`/api/v1/admin/categories/${categoryId}/standings`).set(headers)).body.data.tables[0].rows as Array<{ teamId: string; wins: number; setsWon: number }>;
    expect(rows.find((row) => row.teamId === home.id)).toMatchObject({ wins: 1, setsWon: 0 });
  });

  it('gives rubbers their tie\'s schedule and tells scorers where the tie stands and who is on court', async () => {
    const { headers, communityId, userId } = await organiser('ties-scorer@example.test');
    const { categoryId, squads } = await teamNormalCategory(headers, communityId, { squads: 2 });
    const group = (await planStages(headers, categoryId)).find((stage) => stage.type === 'GROUP')!;
    await request(app).post(`/api/v1/admin/stages/${group.id}/activate`).set(headers).send({}).expect(200);
    const tie = ((await request(app).get('/api/v1/admin/matches').query({ categoryId }).set(headers)).body.data as MatchRow[])[0]!;
    const scheduledAt = '2026-11-04T02:00:00.000Z';
    await request(app).patch(`/api/v1/admin/matches/${tie.id}/schedule`).set(headers).send({ scheduledAt }).expect(200);
    const rubbers = await rubbersOf(headers, tie.id);
    expect(rubbers.map((rubber) => (rubber as unknown as { scheduledAt: string }).scheduledAt)).toEqual([scheduledAt, scheduledAt, scheduledAt]);
    // Rubbers cannot be booked on their own.
    expect((await request(app).patch(`/api/v1/admin/matches/${rubbers[0]!.id}/schedule`).set(headers).send({ scheduledAt })).status).toBe(409);

    const home = squads.find((squad) => squad.id === tie.homeTeamId)!;
    const away = squads.find((squad) => squad.id === tie.awayTeamId)!;
    await setLineup(headers, rubbers[0]!.id, [home.playerIds[0]!], [away.playerIds[0]!]).expect(200);
    await playRubber(headers, rubbers[0]!.id, 'HOME');
    const next = (await request(app).get(`/api/v1/scorer/matches/${rubbers[1]!.id}`).set(headers)).body.data;
    expect(next.context.tie).toMatchObject({ id: tie.id, status: 'IN_PROGRESS', homeRubbersWon: 1, awayRubbersWon: 0 });
    expect(next.context.lineup).toBeNull();
    const played = (await request(app).get(`/api/v1/scorer/matches/${rubbers[0]!.id}`).set(headers)).body.data;
    expect(played.context.lineup).toEqual({
      home: [`Skuad ${squads.indexOf(home)} Pemain 0`],
      away: [`Skuad ${squads.indexOf(away)} Pemain 0`],
    });
    // Assigning a scorer to the tie assigns them to its rubbers; the tie itself is never theirs to score.
    await request(app).post(`/api/v1/admin/matches/${tie.id}/assign-scorer`).set(headers).send({ userId }).expect(200);
    const assigned = (await request(app).get('/api/v1/scorer/matches/assigned').set(headers)).body.data as Array<{ kind: string }>;
    expect(assigned).toHaveLength(2); // the rubber already played is not reassigned
    expect(assigned.every((match) => match.kind === 'RUBBER')).toBe(true);
  });

  it('keeps one community from fielding lineups or scoring rubbers in another community\'s tie', async () => {
    const { headers, communityId } = await organiser('ties-owner@example.test');
    const outsider = await organiser('ties-outsider@example.test');
    const { categoryId, squads } = await teamNormalCategory(headers, communityId, { squads: 2 });
    const group = (await planStages(headers, categoryId)).find((stage) => stage.type === 'GROUP')!;
    await request(app).post(`/api/v1/admin/stages/${group.id}/activate`).set(headers).send({}).expect(200);
    const tie = ((await request(app).get('/api/v1/admin/matches').query({ categoryId }).set(headers)).body.data as MatchRow[])[0]!;
    const [rubber] = await rubbersOf(headers, tie.id);
    const lineup = await setLineup(outsider.headers, rubber!.id, [squads[0]!.playerIds[0]!], [squads[1]!.playerIds[0]!]);
    expect(lineup.status).toBe(403);
    const start = await request(app).post(`/api/v1/scorer/matches/${rubber!.id}/start`).set(outsider.headers).send({ expectedRevision: rubber!.revision });
    expect(start.status).toBe(403);
    expect((await matchOf(headers, rubber!.id)).homeLineup).toBeNull();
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

describe('player directory (global players)', () => {
  async function organiser(email: string) {
    const member = await seedMember('ADMIN', email);
    const { token } = await login(member.email, member.password);
    return { ...member, token, headers: bearer(token) };
  }

  async function categoryFor(owner: { token: string; communityId: string }, discipline: 'SINGLES' | 'DOUBLES' = 'SINGLES') {
    const tournament = await request(app)
      .post('/api/v1/admin/tournaments')
      .set(bearer(owner.token))
      .send({ name: `Open ${randomUUID()}`, slug: `open-${randomUUID()}`, communityId: owner.communityId });
    expect(tournament.status, JSON.stringify(tournament.body)).toBe(201);
    const category = await request(app)
      .post(`/api/v1/admin/tournaments/${tournament.body.data.id as string}/categories`)
      .set(bearer(owner.token))
      .send({ name: discipline, code: discipline === 'SINGLES' ? 'S' : 'D', discipline, format: 'GROUP_KNOCKOUT', minTeams: 2, configuration: twoTeamConfiguration() });
    expect(category.status, JSON.stringify(category.body)).toBe(201);
    return category.body.data.id as string;
  }

  async function createPlayer(owner: { headers: Record<string, string>; communityId: string }, body: Record<string, unknown>, key?: string) {
    return request(app)
      .post('/api/v1/admin/players')
      .set({ ...owner.headers, ...(key === undefined ? {} : { 'Idempotency-Key': key }) })
      .send({ communityId: owner.communityId, ...body });
  }

  const privateValues = ['rifqi@private.test', '+62-811-0000', '1999-02-03', 'Knee injury'];
  const leaks = (payload: unknown) => privateValues.filter((value) => JSON.stringify(payload).includes(value));

  it('creates a global player with creator stewardship and no registration', async () => {
    const bedahulu = await organiser('bedahulu@example.test');
    const created = await createPlayer(bedahulu, { fullName: 'Rifqi Taufiqurrohman', gradeLabel: 'C2', city: 'Denpasar' });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.data).toMatchObject({ fullName: 'Rifqi Taufiqurrohman', gradeLabel: 'C2', club: null, isManagedByActingCommunity: true, affiliations: [] });

    const playerId = created.body.data.id as string;
    const stewards = await connection.db.select().from(playerStewardships).where(eq(playerStewardships.playerId, playerId));
    expect(stewards).toEqual([expect.objectContaining({ communityId: bedahulu.communityId, grantReason: 'CREATED' })]);
    expect(await connection.db.select().from(registrations)).toHaveLength(0);
    expect(await connection.db.select().from(teams)).toHaveLength(0);
  });

  it('lets another community find and register the same player without duplicating it or gaining stewardship', async () => {
    const bedahulu = await organiser('bedahulu@example.test');
    const huraHore = await organiser('hura-hore@example.test');
    const created = await createPlayer(bedahulu, { fullName: 'Rifqi Taufiqurrohman', gradeLabel: 'C2', club: { kind: 'NEW', name: 'PB Bedahulu' } });
    const playerId = created.body.data.id as string;

    const found = await request(app).get('/api/v1/admin/players').query({ communityId: huraHore.communityId, q: 'rifqi' }).set(huraHore.headers);
    expect(found.status).toBe(200);
    expect(found.body.data).toEqual([expect.objectContaining({ id: playerId, gradeLabel: 'C2', club: expect.objectContaining({ name: 'PB Bedahulu' }), isManagedByActingCommunity: false })]);

    const categoryId = await categoryFor(huraHore);
    const registration = await request(app).post(`/api/v1/admin/categories/${categoryId}/registrations`).set(huraHore.headers).send({ playerOneId: playerId });
    expect(registration.status, JSON.stringify(registration.body)).toBe(201);
    expect(registration.body.data.players).toEqual([expect.objectContaining({ playerId, fullName: 'Rifqi Taufiqurrohman', source: 'REGISTRATION' })]);

    expect(await connection.db.select().from(players)).toHaveLength(1);
    const stewards = await connection.db.select().from(playerStewardships).where(eq(playerStewardships.playerId, playerId));
    expect(stewards.map((row) => row.communityId)).toEqual([bedahulu.communityId]);

    const registered = await request(app).get('/api/v1/admin/players').query({ communityId: huraHore.communityId, scope: 'REGISTERED' }).set(huraHore.headers);
    expect(registered.body.data.map((row: { id: string }) => row.id)).toEqual([playerId]);
    const managed = await request(app).get('/api/v1/admin/players').query({ communityId: huraHore.communityId, scope: 'MANAGED' }).set(huraHore.headers);
    expect(managed.body.data).toEqual([]);
  });

  it('keeps each community private profile private and shared identity steward-only', async () => {
    const bedahulu = await organiser('bedahulu@example.test');
    const huraHore = await organiser('hura-hore@example.test');
    const created = await createPlayer(bedahulu, {
      fullName: 'Rifqi',
      privateProfile: { contactEmail: privateValues[0], contactPhone: privateValues[1], birthDate: privateValues[2], gender: 'MALE', notes: privateValues[3] },
    });
    const playerId = created.body.data.id as string;
    expect(leaks(created.body)).toEqual([]);

    const own = await request(app).get(`/api/v1/admin/communities/${bedahulu.communityId}/player-profiles/${playerId}`).set(bedahulu.headers);
    expect(own.status).toBe(200);
    expect(own.body.data).toMatchObject({ contactEmail: privateValues[0], gender: 'MALE', notes: privateValues[3] });

    const search = await request(app).get('/api/v1/admin/players').query({ communityId: huraHore.communityId, q: 'Rifqi' }).set(huraHore.headers);
    const detail = await request(app).get(`/api/v1/admin/players/${playerId}`).query({ communityId: huraHore.communityId }).set(huraHore.headers);
    expect(detail.status).toBe(200);
    expect(leaks(search.body)).toEqual([]);
    expect(leaks(detail.body)).toEqual([]);
    expect(Object.keys(detail.body.data)).not.toContain('contactEmail');

    // Direct-ID routes cannot bypass privacy, whichever community the caller names.
    const foreignProfile = await request(app).get(`/api/v1/admin/communities/${bedahulu.communityId}/player-profiles/${playerId}`).set(huraHore.headers);
    expect(foreignProfile.status).toBe(403);
    const spoofedActing = await request(app).get(`/api/v1/admin/players/${playerId}`).query({ communityId: bedahulu.communityId }).set(huraHore.headers);
    expect(spoofedActing.status).toBe(403);
    const ownEmpty = await request(app).get(`/api/v1/admin/communities/${huraHore.communityId}/player-profiles/${playerId}`).set(huraHore.headers);
    expect(ownEmpty.status).toBe(200);
    expect(ownEmpty.body.data).toMatchObject({ contactEmail: null, updatedAt: null });
    expect(leaks(ownEmpty.body)).toEqual([]);

    const editShared = await request(app).patch(`/api/v1/admin/players/${playerId}`).query({ communityId: huraHore.communityId }).set(huraHore.headers).send({ fullName: 'Hijacked' });
    expect(editShared.status).toBe(403);
    expect(editShared.body.error.code).toBe('FORBIDDEN');
    const affiliate = await request(app).post(`/api/v1/admin/players/${playerId}/affiliations`).query({ communityId: huraHore.communityId }).set(huraHore.headers).send({ club: { kind: 'NEW', name: 'Hura Hore' } });
    expect(affiliate.status).toBe(403);
    expect((await connection.db.select().from(players).where(eq(players.id, playerId)))[0]?.fullName).toBe('Rifqi');

    // Hura Hore may keep its own private profile; it never touches Bedahulu's, and
    // saving it grants no stewardship.
    const saved = await request(app).put(`/api/v1/admin/communities/${huraHore.communityId}/player-profiles/${playerId}`).set(huraHore.headers).send({ contactPhone: '+62-999', notes: 'Hura Hore note' });
    expect(saved.status).toBe(200);
    const profiles = await connection.db.select().from(communityPlayerProfiles).where(eq(communityPlayerProfiles.playerId, playerId));
    expect(profiles).toHaveLength(2);
    expect(profiles.find((row) => row.communityId === bedahulu.communityId)).toMatchObject({ contactPhone: privateValues[1], notes: privateValues[3] });
    expect(await connection.db.select().from(playerStewardships).where(eq(playerStewardships.playerId, playerId))).toHaveLength(1);

    const categoryId = await categoryFor(huraHore);
    await request(app).post(`/api/v1/admin/categories/${categoryId}/registrations`).set(huraHore.headers).send({ playerOneId: playerId }).expect(201);
    const listed = await request(app).get(`/api/v1/admin/categories/${categoryId}/registrations`).set(huraHore.headers);
    expect(leaks(listed.body)).toEqual([]);
    expect(JSON.stringify(listed.body)).not.toContain('+62-999');

    const stewardEdit = await request(app).patch(`/api/v1/admin/players/${playerId}`).query({ communityId: bedahulu.communityId }).set(bedahulu.headers).send({ gradeLabel: 'B2' });
    expect(stewardEdit.status).toBe(200);
    expect(stewardEdit.body.data.gradeLabel).toBe('B2');
  });

  it('keeps club independent from community and supports independent players', async () => {
    const events = await organiser('bali-events@example.test');
    const bedahulu = await organiser('bedahulu@example.test');
    const club = await request(app).post('/api/v1/admin/clubs').set(bedahulu.headers).send({ communityId: bedahulu.communityId, name: 'PB Bedahulu', city: 'Gianyar' });
    expect(club.status).toBe(201);
    const communityCount = (await connection.db.select().from(communities)).length;

    const affiliated = await createPlayer(events, { fullName: 'Rifqi', club: { kind: 'EXISTING', clubId: club.body.data.id } });
    expect(affiliated.status).toBe(201);
    expect(affiliated.body.data.club).toEqual({ id: club.body.data.id, name: 'PB Bedahulu' });
    expect(affiliated.body.data.affiliations).toEqual([expect.objectContaining({ isPrimary: true, endedAt: null, club: expect.objectContaining({ name: 'PB Bedahulu' }) })]);

    const independent = await createPlayer(events, { fullName: 'Made Independent' });
    expect(independent.body.data.club).toBeNull();
    const withNewClub = await createPlayer(events, { fullName: 'Budi', club: { kind: 'NEW', name: 'Hura Hore' } });
    expect(withNewClub.body.data.club).toEqual(expect.objectContaining({ name: 'Hura Hore' }));

    // Creating a club never creates or links a community.
    expect((await connection.db.select().from(communities)).length).toBe(communityCount);
    expect((await connection.db.select().from(clubs)).map((row) => row.name).sort()).toEqual(['Hura Hore', 'PB Bedahulu']);
    const found = await request(app).get('/api/v1/admin/clubs').query({ communityId: events.communityId, q: 'bedah' }).set(events.headers);
    expect(found.body.data).toEqual([expect.objectContaining({ name: 'PB Bedahulu', city: 'Gianyar' })]);

    const missingClub = await createPlayer(events, { fullName: 'Ghost', club: { kind: 'EXISTING', clubId: randomUUID() } });
    expect(missingClub.status).toBe(404);
    expect(await connection.db.select().from(players).where(eq(players.fullName, 'Ghost'))).toHaveLength(0);
  });

  it('registers doubles across communities and preserves distinct-player validation', async () => {
    const bedahulu = await organiser('bedahulu@example.test');
    const huraHore = await organiser('hura-hore@example.test');
    const one = (await createPlayer(bedahulu, { fullName: 'Rifqi' })).body.data.id as string;
    const two = (await createPlayer(huraHore, { fullName: 'Made' })).body.data.id as string;
    const categoryId = await categoryFor(huraHore, 'DOUBLES');

    const same = await request(app).post(`/api/v1/admin/categories/${categoryId}/registrations`).set(huraHore.headers).send({ playerOneId: one, playerTwoId: one });
    expect(same.status).toBe(400);
    const single = await request(app).post(`/api/v1/admin/categories/${categoryId}/registrations`).set(huraHore.headers).send({ playerOneId: one });
    expect(single.status).toBe(400);

    const pair = await request(app).post(`/api/v1/admin/categories/${categoryId}/registrations`).set(huraHore.headers).send({ playerOneId: one, playerTwoId: two });
    expect(pair.status, JSON.stringify(pair.body)).toBe(201);
    const confirmed = await request(app).post(`/api/v1/admin/registrations/${pair.body.data.id as string}/confirm`).set(huraHore.headers).send({});
    expect(confirmed.status).toBe(200);
    const teamsList = await request(app).get(`/api/v1/admin/categories/${categoryId}/teams`).set(huraHore.headers);
    expect(teamsList.body.data[0]).toMatchObject({ displayName: 'Rifqi / Made', members: [{ position: 1, player: expect.objectContaining({ id: one }) }, { position: 2, player: expect.objectContaining({ id: two }) }] });
  });

  it('keeps a quick-created player when registration fails and never duplicates it on retry', async () => {
    const huraHore = await organiser('hura-hore@example.test');
    const categoryId = await categoryFor(huraHore, 'DOUBLES');
    const created = await createPlayer(huraHore, { fullName: 'Quick Player' }, 'quick-create-1');
    expect(created.status).toBe(201);
    const playerId = created.body.data.id as string;

    const failed = await request(app).post(`/api/v1/admin/categories/${categoryId}/registrations`).set(huraHore.headers).send({ playerOneId: playerId });
    expect(failed.status).toBe(400);

    const retried = await createPlayer(huraHore, { fullName: 'Quick Player' }, 'quick-create-1');
    expect(retried.status).toBe(201);
    expect(retried.body.data.id).toBe(playerId);
    expect(await connection.db.select().from(players)).toHaveLength(1);
    expect(await connection.db.select().from(playerStewardships)).toHaveLength(1);
  });

  it('never rewrites confirmed history when the master player changes', async () => {
    const bedahulu = await organiser('bedahulu@example.test');
    const created = await createPlayer(bedahulu, { fullName: 'Rifqi', gradeLabel: 'C2', club: { kind: 'NEW', name: 'PB Bedahulu' } });
    const playerId = created.body.data.id as string;
    const categoryId = await categoryFor(bedahulu);
    const registration = await request(app).post(`/api/v1/admin/categories/${categoryId}/registrations`).set(bedahulu.headers).send({ playerOneId: playerId });
    await request(app).post(`/api/v1/admin/registrations/${registration.body.data.id as string}/confirm`).set(bedahulu.headers).send({}).expect(200);

    await request(app).patch(`/api/v1/admin/players/${playerId}`).query({ communityId: bedahulu.communityId }).set(bedahulu.headers).send({ fullName: 'Rifqi T.', gradeLabel: 'B2' }).expect(200);
    const moved = await request(app).post(`/api/v1/admin/players/${playerId}/affiliations`).query({ communityId: bedahulu.communityId }).set(bedahulu.headers).send({ club: { kind: 'NEW', name: 'PB Sanur' } });
    expect(moved.status).toBe(200);
    expect(moved.body.data.club).toEqual(expect.objectContaining({ name: 'PB Sanur' }));
    expect(moved.body.data.affiliations).toEqual([
      expect.objectContaining({ club: expect.objectContaining({ name: 'PB Sanur' }), endedAt: null }),
      expect.objectContaining({ club: expect.objectContaining({ name: 'PB Bedahulu' }), endedAt: expect.any(String) }),
    ]);

    const teamsList = await request(app).get(`/api/v1/admin/categories/${categoryId}/teams`).set(bedahulu.headers);
    expect(teamsList.body.data[0]).toMatchObject({ displayName: 'Rifqi', clubName: 'PB Bedahulu' });
    expect(teamsList.body.data[0].members[0].player).toMatchObject({ id: playerId, fullName: 'Rifqi', gradeLabel: 'C2', club: 'PB Bedahulu' });
    const regs = await request(app).get(`/api/v1/admin/categories/${categoryId}/registrations`).set(bedahulu.headers);
    expect(regs.body.data[0].players[0]).toMatchObject({ fullName: 'Rifqi', gradeLabel: 'C2', club: expect.objectContaining({ name: 'PB Bedahulu' }) });
    const stored = await connection.db.select().from(teamMembers);
    expect(stored[0]?.snapshot).toMatchObject({ fullName: 'Rifqi', gradeLabel: 'C2' });

    const refreshConfirmed = await request(app).post(`/api/v1/admin/registrations/${registration.body.data.id as string}/refresh-snapshot`).set(bedahulu.headers);
    expect(refreshConfirmed.status).toBe(409);
  });

  it('refreshes a pending snapshot only on explicit request', async () => {
    const bedahulu = await organiser('bedahulu@example.test');
    const playerId = (await createPlayer(bedahulu, { fullName: 'Rifqi', gradeLabel: 'C2' })).body.data.id as string;
    const categoryId = await categoryFor(bedahulu);
    const registration = await request(app).post(`/api/v1/admin/categories/${categoryId}/registrations`).set(bedahulu.headers).send({ playerOneId: playerId });
    await request(app).patch(`/api/v1/admin/players/${playerId}`).query({ communityId: bedahulu.communityId }).set(bedahulu.headers).send({ gradeLabel: 'C1' }).expect(200);

    const untouched = await request(app).get(`/api/v1/admin/categories/${categoryId}/registrations`).set(bedahulu.headers);
    expect(untouched.body.data[0].players[0]).toMatchObject({ gradeLabel: 'C2', source: 'REGISTRATION' });
    const refreshed = await request(app).post(`/api/v1/admin/registrations/${registration.body.data.id as string}/refresh-snapshot`).set(bedahulu.headers);
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.data.players[0]).toMatchObject({ gradeLabel: 'C1', source: 'REFRESH' });
  });

  it('paginates the directory in the database and hides archived players from new selection', async () => {
    const bedahulu = await organiser('bedahulu@example.test');
    for (const fullName of ['Ayu', 'Budi', 'Citra']) await createPlayer(bedahulu, { fullName });
    const first = await request(app).get('/api/v1/admin/players').query({ communityId: bedahulu.communityId, pageSize: 2 }).set(bedahulu.headers);
    expect(first.body.data.map((row: { fullName: string }) => row.fullName)).toEqual(['Ayu', 'Budi']);
    expect(first.body.meta.pagination).toEqual({ page: 1, pageSize: 2, total: 3, totalPages: 2 });
    const second = await request(app).get('/api/v1/admin/players').query({ communityId: bedahulu.communityId, pageSize: 2, page: 2 }).set(bedahulu.headers);
    expect(second.body.data.map((row: { fullName: string }) => row.fullName)).toEqual(['Citra']);

    const citra = (await connection.db.select().from(players).where(eq(players.fullName, 'Citra')))[0]!;
    await connection.db.update(players).set({ deletedAt: new Date().toISOString() }).where(eq(players.id, citra.id));
    const afterArchive = await request(app).get('/api/v1/admin/players').query({ communityId: bedahulu.communityId, q: 'citra' }).set(bedahulu.headers);
    expect(afterArchive.body.data).toEqual([]);
    const categoryId = await categoryFor(bedahulu);
    const archived = await request(app).post(`/api/v1/admin/categories/${categoryId}/registrations`).set(bedahulu.headers).send({ playerOneId: citra.id });
    expect(archived.status).toBe(404);

    const outsider = await seedUser('outsider@example.test');
    const { token } = await login(outsider.email, outsider.password);
    const denied = await request(app).get('/api/v1/admin/players').query({ communityId: bedahulu.communityId }).set(bearer(token));
    expect(denied.status).toBe(403);
    const unscoped = await request(app).get('/api/v1/admin/players').set(bedahulu.headers);
    expect(unscoped.status).toBe(400);
  });

  it('grants directory access only to organisers and private data only through the named community', async () => {
    const bedahulu = await organiser('bedahulu@example.test');
    const created = await createPlayer(bedahulu, { fullName: 'Rifqi', privateProfile: { contactEmail: privateValues[0], notes: privateValues[3] } }, 'private-create');
    const playerId = created.body.data.id as string;
    const replay = await createPlayer(bedahulu, { fullName: 'Rifqi', privateProfile: { contactEmail: privateValues[0], notes: privateValues[3] } }, 'private-create');
    expect(replay.body.data.id).toBe(playerId);
    expect(leaks(replay.body)).toEqual([]);

    // A MEMBER of the community, a scorer with no membership, and an anonymous caller
    // have no organiser directory privileges.
    const member = await seedUser('member@example.test');
    await grantMembership(bedahulu.communityId, member.id, 'MEMBER');
    const memberHeaders = bearer((await login(member.email, member.password)).token);
    expect((await request(app).get('/api/v1/admin/players').query({ communityId: bedahulu.communityId }).set(memberHeaders)).status).toBe(403);
    expect((await request(app).post('/api/v1/admin/players').set(memberHeaders).send({ communityId: bedahulu.communityId, fullName: 'X' })).status).toBe(403);
    expect((await request(app).get(`/api/v1/admin/communities/${bedahulu.communityId}/player-profiles/${playerId}`).set(memberHeaders)).status).toBe(403);
    const scorer = await seedUser('scorer-only@example.test');
    const scorerHeaders = bearer((await login(scorer.email, scorer.password)).token);
    expect((await request(app).get(`/api/v1/admin/players/${playerId}`).query({ communityId: bedahulu.communityId }).set(scorerHeaders)).status).toBe(403);
    expect((await request(app).get('/api/v1/admin/players').query({ communityId: bedahulu.communityId })).status).toBe(401);

    // A user who administers BOTH communities still gets private data only for the
    // community explicitly named in the request.
    const huraHore = await organiser('hura-hore@example.test');
    await grantMembership(bedahulu.communityId, huraHore.id, 'ADMIN');
    const viaHura = await request(app).get(`/api/v1/admin/communities/${huraHore.communityId}/player-profiles/${playerId}`).set(huraHore.headers);
    expect(viaHura.status).toBe(200);
    expect(leaks(viaHura.body)).toEqual([]);
    const detailViaHura = await request(app).get(`/api/v1/admin/players/${playerId}`).query({ communityId: huraHore.communityId }).set(huraHore.headers);
    expect(detailViaHura.body.data.isManagedByActingCommunity).toBe(false);
    expect(leaks(detailViaHura.body)).toEqual([]);
    const viaBedahulu = await request(app).get(`/api/v1/admin/communities/${bedahulu.communityId}/player-profiles/${playerId}`).set(huraHore.headers);
    expect(viaBedahulu.body.data).toMatchObject({ contactEmail: privateValues[0] });
    const editViaHura = await request(app).patch(`/api/v1/admin/players/${playerId}`).query({ communityId: huraHore.communityId }).set(huraHore.headers).send({ gradeLabel: 'A1' });
    expect(editViaHura.status).toBe(403);
  });

  it('ends an affiliation, leaving an independent player with history', async () => {
    const bedahulu = await organiser('bedahulu@example.test');
    const created = await createPlayer(bedahulu, { fullName: 'Rifqi', club: { kind: 'NEW', name: 'PB Bedahulu' } });
    const affiliationId = created.body.data.affiliations[0].id as string;
    const ended = await request(app).post(`/api/v1/admin/players/${created.body.data.id as string}/affiliations/${affiliationId}/end`).query({ communityId: bedahulu.communityId }).set(bedahulu.headers);
    expect(ended.status).toBe(200);
    expect(ended.body.data.club).toBeNull();
    expect(ended.body.data.affiliations).toEqual([expect.objectContaining({ id: affiliationId, endedAt: expect.any(String) })]);
    expect(await connection.db.select().from(playerAffiliations)).toHaveLength(1);
  });
});

describe('TMS sync', () => {
  type Fixture = { id: number; name: string; description: string | null; location: string; start_date: string; end_date: string; registrations: unknown[] };
  const BEDAHULU = { id: 1, name: 'PB BEDAHULU' };
  const HAPPY = { id: 3, name: 'HAPPY BC' };
  const GRADE_B = { id: 20, name: 'Grade B - Ganda Umum', match_format: 'double', order_index: 20 };
  const GRADE_C = { id: 32, name: 'Grade C - Ganda Umum', match_format: 'double', order_index: 32 };

  function player(id: number, name: string, role: 'player_1' | 'player_2', community = BEDAHULU, grade = 'B1', gender = 'L') {
    return { id, name, gender, community_id: community.id, grade: { id: 1, name: grade }, pivot: { role } };
  }
  function registration(id: number, category: typeof GRADE_B, people: unknown[], options: { step?: string; finalStatus?: string; community?: typeof BEDAHULU } = {}) {
    return {
      id, event_id: 7, community_id: (options.community ?? BEDAHULU).id, tournament_category_id: category.id, team_name: null,
      step: options.step ?? 'paid', status: 'approve', final_status: options.finalStatus ?? 'confirmed',
      community: options.community ?? BEDAHULU, tournament_category: category, players: people,
    };
  }
  function event(): Fixture {
    return {
      id: 7, name: 'WBH Smash Battle Championship 2026', description: 'Membawa pasangan', location: 'Wijanto Badminton Hall',
      start_date: '2026-11-04', end_date: '2026-11-06',
      registrations: [
        registration(1, GRADE_B, [player(101, 'Tamzil', 'player_1'), player(102, 'Gung Yoga', 'player_2')]),
        registration(2, GRADE_B, [player(103, 'Wira', 'player_1', HAPPY), player(104, 'Ezra', 'player_2', HAPPY, 'B2', 'P')], { step: 'waiting payment', community: HAPPY }),
        registration(3, GRADE_C, [player(105, 'Ferdin', 'player_1', HAPPY, 'C2'), player(106, 'Azrul', 'player_2', HAPPY, 'C3')], { community: HAPPY }),
        registration(4, GRADE_C, [player(107, 'Novia', 'player_1')]),
        registration(5, GRADE_B, [player(108, 'Rico', 'player_1'), player(109, 'Eko', 'player_2')], { finalStatus: 'pending' }),
      ],
    };
  }

  /** Behaves like TMS: the list holds only unsynced events, refresh serves only synced ones. */
  function fakeTms(fixtures: Fixture[]) {
    const synced = new Set<number>();
    const markSynced: number[] = [];
    const client: TmsClient = {
      listEvents: async () => fixtures.filter((fixture) => !synced.has(fixture.id)).map((fixture) => tmsEventSchema.parse(fixture)),
      refreshEvent: async (eventId) => {
        const fixture = fixtures.find((candidate) => candidate.id === eventId && synced.has(eventId));
        return fixture === undefined ? null : tmsEventSchema.parse(fixture);
      },
      markSynced: async (eventId) => { synced.add(eventId); markSynced.push(eventId); },
    };
    return { client, markSynced };
  }

  async function organiserWith(tms: TmsClient | null) {
    app = createApp(createApplicationContext(config, connection.db, connection), { tmsClient: tms });
    const owner = await seedMember('OWNER', `tms-${randomUUID()}@example.test`);
    const { token } = await login(owner.email, owner.password);
    const headers = bearer(token);
    const call = (action: 'preview' | 'sync', eventId = 7) => request(app).post(`/api/v1/admin/integrations/tms/events/${eventId}/${action}`).set(headers).send({ communityId: owner.communityId });
    return { owner, headers, call };
  }

  async function registrationsOf(categoryId: string) {
    return connection.db.select().from(registrations).where(eq(registrations.categoryId, categoryId));
  }

  it('previews without writing, then imports: every confirmed pair becomes a team, paid or not', async () => {
    const fixture = event();
    const tms = fakeTms([fixture]);
    const { owner, headers, call } = await organiserWith(tms.client);

    const listed = await request(app).get('/api/v1/admin/integrations/tms/events').query({ communityId: owner.communityId }).set(headers);
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    expect(listed.body.data).toEqual([expect.objectContaining({ externalId: 7, link: null, tms: expect.objectContaining({ registrations: 4, paid: 3 }) })]);

    const preview = await call('preview');
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body.data).toMatchObject({ applied: false, tournamentAction: 'CREATE', playersToCreate: 6, skipped: [{ registrationId: 4 }] });
    expect(preview.body.data.categories).toEqual([
      expect.objectContaining({ name: 'Grade B - Ganda Umum', action: 'CREATE', teamsToCreate: 2, pendingToCreate: 0 }),
      expect.objectContaining({ name: 'Grade C - Ganda Umum', action: 'CREATE', teamsToCreate: 1, pendingToCreate: 0 }),
    ]);
    expect(await connection.db.select().from(tournaments)).toHaveLength(0);
    expect(await connection.db.select().from(players)).toHaveLength(0);
    expect(await connection.db.select().from(externalLinks)).toHaveLength(0);
    expect(tms.markSynced).toEqual([]);

    const synced = await call('sync');
    expect(synced.status, JSON.stringify(synced.body)).toBe(200);
    const plan = synced.body.data;
    expect(plan).toMatchObject({ applied: true, playersToCreate: 6 });
    // The preview predicted exactly what the sync then did.
    const withoutIds = (entries: Array<Record<string, unknown>>) => entries.map((entry) => ({ ...entry, categoryId: null }));
    expect(withoutIds(plan.categories)).toEqual(withoutIds(preview.body.data.categories));
    expect(tms.markSynced).toEqual([7]);

    const [tournament] = await connection.db.select().from(tournaments);
    expect(tournament).toMatchObject({ id: plan.tournamentId, communityId: owner.communityId, name: fixture.name, slug: 'wbh-smash-battle-championship-2026', venue: 'Wijanto Badminton Hall', startDate: '2026-11-04', endDate: '2026-11-06', timezone: 'Asia/Makassar', status: 'DRAFT' });
    const categories = await connection.db.select().from(tournamentCategories).where(eq(tournamentCategories.tournamentId, plan.tournamentId));
    expect(categories.map((category) => [category.code, category.discipline]).sort()).toEqual([['B_GU', 'DOUBLES'], ['C_GU', 'DOUBLES']]);
    // TMS does not know the format, so each imported category waits for the organiser to pick one.
    expect(categories.every((category) => !category.formatChosen)).toBe(true);
    // TMS has no concept of competition mode either (Phase 12.2): every synced category stays INDIVIDUAL.
    expect(categories.every((category) => category.competitionMode === 'INDIVIDUAL')).toBe(true);

    const gradeB = categories.find((category) => category.code === 'B_GU')!;
    const rows = await registrationsOf(gradeB.id);
    // Payment is recorded as TMS reports it, but never keeps a confirmed pair out.
    expect(rows.map((row) => [row.status, row.paymentStatus]).sort()).toEqual([['CONFIRMED', 'PAID'], ['CONFIRMED', 'UNPAID']]);
    const gradeBTeams = await connection.db.select().from(teams).where(eq(teams.categoryId, gradeB.id));
    expect(gradeBTeams.map((team) => [team.displayName, team.clubName]).sort()).toEqual([['Tamzil / Gung Yoga', 'PB BEDAHULU'], ['Wira / Ezra', 'HAPPY BC']]);

    const tamzil = (await connection.db.select().from(players).where(eq(players.fullName, 'Tamzil')))[0]!;
    expect(tamzil).toMatchObject({ gradeLabel: 'B1', gradeScheme: 'TMS', originCommunityId: owner.communityId });
    const profile = (await connection.db.select().from(communityPlayerProfiles).where(eq(communityPlayerProfiles.playerId, tamzil.id)))[0];
    expect(profile?.gender).toBe('MALE');
    expect((await connection.db.select().from(clubs)).map((club) => club.name).sort()).toEqual(['HAPPY BC', 'PB BEDAHULU']);

    const detail = await request(app).get(`/api/v1/admin/tournaments/${plan.tournamentId}`).set(headers);
    expect(detail.body.data.tms).toEqual({ eventId: 7, lastSyncedAt: expect.any(String) });
    const listedRegistrations = await request(app).get(`/api/v1/admin/categories/${gradeB.id}/registrations`).set(headers);
    expect(listedRegistrations.body.data.map((row: { importedFrom: string | null }) => row.importedFrom)).toEqual(['TMS', 'TMS']);

    // Synced events leave the TMS list; the import is still shown, from the local tournament.
    const after = await request(app).get('/api/v1/admin/integrations/tms/events').query({ communityId: owner.communityId }).set(headers);
    expect(after.body.data).toEqual([expect.objectContaining({ externalId: 7, tms: null, link: expect.objectContaining({ tournamentId: plan.tournamentId }) })]);
  });

  it('refreshes idempotently, follows TMS until the draw, then only reports differences', async () => {
    const fixture = event();
    const tms = fakeTms([fixture]);
    const { call } = await organiserWith(tms.client);
    const first = (await call('sync')).body.data;

    const again = await call('sync');
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.data).toMatchObject({ tournamentAction: 'UPDATE', tournamentId: first.tournamentId, playersToCreate: 0, playersMatched: 6 });
    expect(again.body.data.categories.map((entry: { action: string; teamsToCreate: number; unchanged: number }) => [entry.action, entry.teamsToCreate, entry.unchanged])).toEqual([['SYNC', 0, 2], ['SYNC', 0, 1]]);
    expect(await connection.db.select().from(registrations)).toHaveLength(3);
    expect(tms.markSynced).toEqual([7]);

    // In TMS: Wira/Ezra pay, Tamzil/Gung Yoga withdraw, a new unpaid pair joins.
    (fixture.registrations[1] as { step: string }).step = 'paid';
    (fixture.registrations[0] as { final_status: string }).final_status = 'cancelled';
    fixture.registrations.push(registration(6, GRADE_B, [player(110, 'Huda', 'player_1'), player(111, 'Nanda', 'player_2')], { step: 'waiting payment' }));
    const refreshed = await call('sync');
    expect(refreshed.status, JSON.stringify(refreshed.body)).toBe(200);
    const gradeBPlan = refreshed.body.data.categories[0];
    expect(gradeBPlan).toMatchObject({ action: 'SYNC', teamsToCreate: 1, registrationsToCancel: 1, unchanged: 1 });
    const gradeB = await registrationsOf(gradeBPlan.categoryId);
    expect(gradeB.map((row) => [row.status, row.paymentStatus]).sort()).toEqual([['CANCELLED', 'PAID'], ['CONFIRMED', 'PAID'], ['CONFIRMED', 'UNPAID']]);
    expect((await connection.db.select().from(teams).where(eq(teams.categoryId, gradeBPlan.categoryId))).map((team) => team.displayName).sort()).toEqual(['Huda / Nanda', 'Wira / Ezra']);

    // After the draw a category's teams are frozen: TMS changes are listed, not applied.
    const gradeCId = refreshed.body.data.categories[1].categoryId as string;
    await connection.db.update(tournamentCategories).set({ status: 'GROUP_STAGE' }).where(eq(tournamentCategories.id, gradeCId));
    fixture.registrations.push(registration(7, GRADE_C, [player(112, 'Dediana', 'player_1'), player(113, 'Rico', 'player_2')]));
    (fixture.registrations[2] as { final_status: string }).final_status = 'cancelled';
    const locked = await call('sync');
    expect(locked.status, JSON.stringify(locked.body)).toBe(200);
    expect(locked.body.data.categories[1]).toMatchObject({ action: 'LOCKED', teamsToCreate: 0, registrationsToCancel: 0 });
    expect(locked.body.data.categories[1].differences).toEqual(expect.arrayContaining([
      expect.stringContaining('Baru di TMS: Dediana / Rico'),
      expect.stringContaining('tidak dibatalkan karena undian sudah dilakukan'),
    ]));
    expect((await registrationsOf(gradeCId)).map((row) => row.status)).toEqual(['CONFIRMED']);
  });

  it('withdraws and re-adds pairs whose players were swapped in TMS before the draw', async () => {
    const fixture = event();
    fixture.registrations.push(registration(8, GRADE_B, [player(120, 'Bayu', 'player_1'), player(121, 'Dewa', 'player_2')]));
    const tms = fakeTms([fixture]);
    const { call } = await organiserWith(tms.client);
    const categoryId = (await call('sync')).body.data.categories[0].categoryId as string;

    // Tamzil/Gung Yoga + Bayu/Dewa become Tamzil/Bayu + Gung Yoga/Dewa.
    (fixture.registrations[0] as { players: unknown[] }).players = [player(101, 'Tamzil', 'player_1'), player(120, 'Bayu', 'player_2')];
    (fixture.registrations[5] as { players: unknown[] }).players = [player(102, 'Gung Yoga', 'player_1'), player(121, 'Dewa', 'player_2')];
    const swapped = await call('sync');
    expect(swapped.status, JSON.stringify(swapped.body)).toBe(200);
    expect(swapped.body.data.skipped).toEqual([{ registrationId: 4, reason: expect.any(String) }]);
    expect(swapped.body.data.categories[0]).toMatchObject({ teamsToCreate: 2, registrationsToCancel: 2 });
    const names = (await connection.db.select().from(teams).where(eq(teams.categoryId, categoryId))).map((team) => team.displayName).sort();
    expect(names).toEqual(['Gung Yoga / Dewa', 'Tamzil / Bayu', 'Wira / Ezra']);
  });

  it('matches players across events by TMS id only, never by name', async () => {
    const first = event();
    const second: Fixture = { ...event(), id: 8, name: 'Race to Champions 2026', registrations: [
      registration(20, GRADE_C, [player(101, 'Tamzil', 'player_1'), player(201, 'Tamzil', 'player_2')]),
    ] };
    const tms = fakeTms([first, second]);
    const { call } = await organiserWith(tms.client);
    await call('sync', 7).expect(200);
    const result = await call('sync', 8);
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    expect(result.body.data).toMatchObject({ playersMatched: 1, playersToCreate: 1 });
    expect(await connection.db.select().from(players).where(eq(players.fullName, 'Tamzil'))).toHaveLength(2);
    expect(await connection.db.select().from(tournaments)).toHaveLength(2);
  });

  it('reports an unconfigured integration and keeps other communities out', async () => {
    const unconfigured = await organiserWith(null);
    const missing = await request(app).get('/api/v1/admin/integrations/tms/events').query({ communityId: unconfigured.owner.communityId }).set(unconfigured.headers);
    expect(missing.status).toBe(409);
    expect(missing.body.error.code).toBe('INTEGRATION_NOT_CONFIGURED');

    const tms = fakeTms([event()]);
    const { headers } = await organiserWith(tms.client);
    const foreign = await request(app).post('/api/v1/admin/integrations/tms/events/7/sync').set(headers).send({ communityId: unconfigured.owner.communityId });
    expect(foreign.status).toBe(403);
    expect(await connection.db.select().from(tournaments)).toHaveLength(0);
  });
});

describe('category format choice', () => {
  it('needs a chosen format before planning stages, and fixes the format once a stage starts', async () => {
    const owner = await seedMember('OWNER', 'format-owner@example.test');
    const { token } = await login(owner.email, owner.password);
    const headers = bearer(token);
    const tournamentId = (await request(app).post('/api/v1/admin/tournaments').set(headers).send({ name: 'Format Open', slug: 'format-open', communityId: owner.communityId })).body.data.id as string;

    // Created without a format, like a category imported from TMS.
    const created = await request(app).post(`/api/v1/admin/tournaments/${tournamentId}/categories`).set(headers).send({ name: 'Grade B', code: 'B', discipline: 'DOUBLES', minTeams: 2 });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.data.formatChosen).toBe(false);
    const categoryId = created.body.data.id as string;
    const refused = await request(app).post(`/api/v1/admin/categories/${categoryId}/stages`).set(headers).send({});
    expect(refused.status).toBe(422);
    expect(refused.body.error).toMatchObject({ code: 'INVALID_CONFIGURATION', message: expect.stringContaining('Format & aturan') });

    // Group stage only: the group format with the knockout switched off.
    const groupOnly = { ...twoTeamConfiguration(), knockout: { ...DEFAULT_EXAMPLE_CONFIGURATION.knockout, enabled: false } };
    const saved = await request(app).put(`/api/v1/admin/categories/${categoryId}/configuration`).set(headers).send({ configuration: groupOnly });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const detail = await request(app).get(`/api/v1/admin/categories/${categoryId}`).set(headers);
    expect(detail.body.data).toMatchObject({ formatChosen: true, format: 'GROUP_KNOCKOUT', formatSummary: { knockout: null } });
    const groupPlan = await request(app).post(`/api/v1/admin/categories/${categoryId}/stages`).set(headers).send({});
    expect(groupPlan.status, JSON.stringify(groupPlan.body)).toBe(200);
    expect(groupPlan.body.data.map((stage: { type: string; name: string }) => [stage.type, stage.name])).toEqual([['GROUP', 'Fase Grup']]);

    // Before play the organiser can still switch; the unstarted plan is rebuilt for the new format.
    const knockoutOnly = { ...DEFAULT_EXAMPLE_CONFIGURATION, format: 'SINGLE_ELIMINATION', groupStage: { ...DEFAULT_EXAMPLE_CONFIGURATION.groupStage, enabled: false }, knockout: { ...DEFAULT_EXAMPLE_CONFIGURATION.knockout, enabled: true, seedingStrategy: 'STANDARD_SEEDED' } };
    const switched = await request(app).put(`/api/v1/admin/categories/${categoryId}/configuration`).set(headers).send({ configuration: knockoutOnly });
    expect(switched.status, JSON.stringify(switched.body)).toBe(200);
    expect((await connection.db.select().from(tournamentCategories).where(eq(tournamentCategories.id, categoryId)))[0]?.format).toBe('SINGLE_ELIMINATION');
    const knockoutPlan = await request(app).post(`/api/v1/admin/categories/${categoryId}/stages`).set(headers).send({});
    expect(knockoutPlan.body.data.map((stage: { type: string }) => stage.type)).toEqual(['KNOCKOUT']);

    // Once a stage is under way the format is fixed.
    await connection.db.update(stages).set({ status: 'ACTIVE', configSnapshot: knockoutOnly, activatedAt: new Date().toISOString() }).where(eq(stages.categoryId, categoryId));
    const locked = await request(app).put(`/api/v1/admin/categories/${categoryId}/configuration`).set(headers).send({ configuration: groupOnly });
    expect(locked.status).toBe(409);
    expect(locked.body.error.code).toBe('CONFIGURATION_LOCKED');
  });
});

describe('court availability', () => {
  async function scheduleFixture() {
    const owner = await seedMember('OWNER', `courts-${randomUUID()}@example.test`);
    const { token } = await login(owner.email, owner.password);
    const tournamentId = randomUUID();
    const categoryId = randomUUID();
    const stageId = randomUUID();
    const groupId = randomUUID();
    const [open, other, closed] = [randomUUID(), randomUUID(), randomUUID()];
    await connection.db.insert(tournaments).values({ id: tournamentId, communityId: owner.communityId, slug: `courts-${tournamentId}`, name: 'Courts Open', drawSeed: 1, matchDurationMinutes: 30 });
    await connection.db.insert(tournamentCategories).values({ id: categoryId, tournamentId, name: 'Singles', code: 'S', discipline: 'SINGLES', format: 'GROUP_KNOCKOUT' });
    await connection.db.insert(courts).values([
      { id: open, tournamentId, name: 'Lapangan 1' },
      { id: other, tournamentId, name: 'Lapangan 2' },
      { id: closed, tournamentId, name: 'Lapangan 3', status: 'UNAVAILABLE' },
    ]);
    await connection.db.insert(stages).values({ id: stageId, categoryId, sequence: 1, name: 'Fase Grup', type: 'GROUP' });
    await connection.db.insert(groups).values({ id: groupId, stageId, categoryId, name: 'Grup A', displayOrder: 0 });
    const teamIds = Array.from({ length: 6 }, () => randomUUID());
    await connection.db.insert(teams).values(teamIds.map((id, index) => ({ id, categoryId, displayName: `Tim ${index + 1}` })));
    const matchIds = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const pairs = [[0, 1], [2, 3], [4, 5], [0, 2]] as const;
    await connection.db.insert(matches).values(matchIds.map((id, index) => ({
      id, tournamentId, categoryId, stageId, groupId, roundNumber: 1, roundLabel: 'Putaran 1', matchNumber: index + 1,
      homeTeamId: teamIds[pairs[index]![0]], awayTeamId: teamIds[pairs[index]![1]], scoringRulesSnapshot: DEFAULT_EXAMPLE_CONFIGURATION.scoring,
    })));
    const schedule = (matchId: string, body: { courtId?: string | null; scheduledAt?: string | null }) => request(app).patch(`/api/v1/admin/matches/${matchId}/schedule`).set(bearer(token)).send(body);
    return { token, matchIds, courts: { open, other, closed }, schedule };
  }

  it('refuses a closed court and a booking that overlaps one match length on the same court', async () => {
    const { matchIds, courts: court, schedule } = await scheduleFixture();
    expect((await schedule(matchIds[0]!, { courtId: court.open, scheduledAt: '2026-11-04T02:00:00.000Z' })).status).toBe(200);

    // Twenty minutes later is inside the first match's 30 minutes.
    const overlap = await schedule(matchIds[1]!, { courtId: court.open, scheduledAt: '2026-11-04T02:20:00.000Z' });
    expect(overlap.status).toBe(409);
    expect(overlap.body.error).toMatchObject({ code: 'COURT_OCCUPIED', message: expect.stringContaining('Lapangan 1 sudah dipakai pertandingan #1') });
    // One full match length later, or another court, is fine.
    expect((await schedule(matchIds[1]!, { courtId: court.open, scheduledAt: '2026-11-04T02:30:00.000Z' })).status).toBe(200);
    expect((await schedule(matchIds[2]!, { courtId: court.other, scheduledAt: '2026-11-04T02:00:00.000Z' })).status).toBe(200);

    const closed = await schedule(matchIds[2]!, { courtId: court.closed });
    expect(closed.status).toBe(409);
    expect(closed.body.error).toMatchObject({ code: 'COURT_UNAVAILABLE', message: expect.stringContaining('Lapangan 3 sedang ditutup') });

    // Moving only the time is still checked against the court the match keeps.
    const moved = await schedule(matchIds[1]!, { scheduledAt: '2026-11-04T02:10:00.000Z' });
    expect(moved.status).toBe(409);
    expect(moved.body.error.code).toBe('COURT_OCCUPIED');
  });

  it('refuses to schedule a team into two overlapping matches', async () => {
    const { matchIds, courts: court, schedule } = await scheduleFixture();
    expect((await schedule(matchIds[0]!, { courtId: court.open, scheduledAt: '2026-11-04T02:00:00.000Z' })).status).toBe(200);
    // Match 4 shares team 1 with match 1.
    const clash = await schedule(matchIds[3]!, { courtId: court.other, scheduledAt: '2026-11-04T02:15:00.000Z' });
    expect(clash.status).toBe(409);
    expect(clash.body.error.code).toBe('TEAM_ALREADY_PLAYING');
  });

  it('will not start a match on a court that was closed after it was scheduled', async () => {
    const { token, matchIds, courts: court } = await scheduleFixture();
    await connection.db.update(matches).set({ courtId: court.closed }).where(eq(matches.id, matchIds[0]!));
    const started = await request(app).post(`/api/v1/scorer/matches/${matchIds[0]!}/start`).set(bearer(token)).send({ expectedRevision: 0 });
    expect(started.status).toBe(409);
    expect(started.body.error.code).toBe('COURT_UNAVAILABLE');
  });
});

async function relayFixture(knockout = false, checkpoints: number[] | null = [2, 4]) {
  const owner = await seedMember('OWNER', 'relay-owner@example.test');
  const auth = bearer((await login(owner.email, owner.password)).token);
  const send = async (path: string, body: object) => {
    const response = await request(app).post('/api/v1/admin/' + path).set(auth).send(body);
    expect(response.status, JSON.stringify(response.body)).toBeLessThan(300);
    return response.body.data;
  };
  const tournament = await send('tournaments', { name: 'Relay Cup', slug: 'relay-cup', communityId: owner.communityId });
  const category = await send(`tournaments/${tournament.id}/categories`, { name: 'Estafet', code: 'RLY', discipline: 'DOUBLES', competitionMode: 'TEAM', teamMatchFormat: 'RELAY', rosterSize: 3, ...(checkpoints ? { relayCheckpoints: checkpoints } : {}), ...(knockout ? { format: 'SINGLE_ELIMINATION' } : { configuration: { ...twoTeamConfiguration(), qualification: { ...twoTeamConfiguration().qualification, topNPerGroup: 2 } } }) });
  for (let squad = 0; squad < (knockout ? 4 : 2); squad++) {
    const playerIds: string[] = [];
    for (let i = 0; i < 3; i++) playerIds.push((await send('players', { fullName: `Team ${squad} Player ${i}`, communityId: owner.communityId })).id as string);
    await send(`categories/${category.id}/teams`, { displayName: `Team ${squad}`, seed: squad + 1, playerIds });
  }
  await send(`tournaments/${tournament.id}/publish`, {});
  const planned = await send(`categories/${category.id}/stages`, {}) as Array<{ id: string; type: string }>;
  return { auth, owner, send, tournamentId: tournament.id as string, categoryId: category.id as string, stageId: planned[0]!.id, planned };
}
async function details(auth: Record<string, string>, id: string): Promise<MatchDetail> {
  const response = await request(app).get(`/api/v1/admin/matches/${id}`).set(auth).expect(200);
  return matchDetailSchema.parse(response.body.data);
}
async function fixtures(f: Awaited<ReturnType<typeof relayFixture>>) {
  await f.send(`stages/${f.stageId}/activate`, {});
  if (f.planned[0]!.type === 'KNOCKOUT') await f.send(`stages/${f.stageId}/bracket/generate`, {});
  const response = await request(app).get(`/api/v1/admin/matches?categoryId=${f.categoryId}`).set(f.auth).expect(200);
  return response.body.data as MatchDetail[];
}
function command(auth: Record<string, string>, match: MatchDetail, command: RelayCommandRequest['command'], extra = {}) {
  return request(app).post(`/api/v1/scorer/matches/${match.id}/relay`).set(auth).send({ command, expectedRevision: match.revision, ...(command.type === 'CORRECT_SCORE' ? { reason: 'Score correction' } : {}), ...extra });
}
async function play(auth: Record<string, string>, match: MatchDetail, cmd: RelayCommandRequest['command']) {
  const response = await command(auth, match, cmd);
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return matchDetailSchema.parse(response.body.data);
}
const lineup = (match: MatchDetail): RelayCommandRequest['command'] => ({ type: 'START_SEGMENT', homeLineup: match.relay!.rosters.home.slice(0, 2).map((p) => p.id), awayLineup: match.relay!.rosters.away.slice(0, 2).map((p) => p.id) });

describe('TEAM RELAY integration', { timeout: 30_000 }, () => {
  it('requires valid checkpoints before activation and freezes configured group fixtures', async () => {
    const f = await relayFixture(false, null);
    await request(app).post(`/api/v1/admin/stages/${f.stageId}/activate`).set(f.auth).send({}).expect(422);
    await request(app).patch(`/api/v1/admin/categories/${f.categoryId}`).set(f.auth).send({ relayCheckpoints: [4, 2] }).expect(400);
    await request(app).patch(`/api/v1/admin/categories/${f.categoryId}`).set(f.auth).send({ relayCheckpoints: [2, 4] }).expect(200);
    const rows = await fixtures(f);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'SINGLE', relay: { state: { configuration: { checkpoints: [2, 4] } } } });
    await request(app).patch(`/api/v1/admin/categories/${f.categoryId}`).set(f.auth).send({ relayCheckpoints: [5] }).expect(409);
    expect(await connection.db.select().from(matchSets)).toHaveLength(0);
    expect(await connection.db.select().from(matches)).toHaveLength(1);
  });
  it('enforces roster gates, cumulative checkpoints, latest corrections and point standings', async () => {
    const f = await relayFixture(); const [row] = await fixtures(f); let match = await details(f.auth, row!.id);
    expect((await command(f.auth, match, { type: 'POINT', side: 'HOME' })).status).toBe(409);
    expect((await command(f.auth, match, { type: 'START_SEGMENT', homeLineup: [randomUUID(), randomUUID()], awayLineup: match.relay!.rosters.away.slice(0, 2).map((p) => p.id) })).status).toBe(422);
    await request(app).post(`/api/v1/scorer/matches/${match.id}/start`).set(f.auth).send({ expectedRevision: match.revision }).expect(409);
    match = await play(f.auth, match, lineup(match));
    match = await play(f.auth, match, { type: 'POINT', side: 'HOME' });
    match = await play(f.auth, match, { type: 'CORRECT_SCORE', segmentNumber: 1, homeScore: 0, awayScore: 1 });
    match = await play(f.auth, match, { type: 'POINT', side: 'AWAY' });
    expect(match.relay).toMatchObject({ homeScore: 0, awayScore: 2, canScore: false, canStartSegment: true });
    expect((await command(f.auth, match, { type: 'POINT', side: 'HOME' })).status).toBe(409);
    match = await play(f.auth, match, lineup(match));
    expect((await command(f.auth, match, { type: 'CORRECT_SCORE', segmentNumber: 1, homeScore: 1, awayScore: 0 })).status).toBe(409);
    match = await play(f.auth, match, { type: 'CORRECT_SCORE', segmentNumber: 2, homeScore: 4, awayScore: 3 });
    expect(match).toMatchObject({ status: 'COMPLETED', winnerTeamId: match.homeTeamId, sets: [] });
    const standings = await request(app).get(`/api/v1/admin/categories/${f.categoryId}/standings`).set(f.auth).expect(200);
    expect(standings.body.data.tables[0].rows[0]).toMatchObject({ teamId: match.homeTeamId, wins: 1, setsWon: 0, setsLost: 0, pointsFor: 4, pointsAgainst: 3 });
    await f.send(`stages/${f.stageId}/complete`, {});
    const qualification = await request(app).get(`/api/v1/admin/categories/${f.categoryId}/qualification`).set(f.auth).expect(200);
    expect(qualification.body.data.status).not.toBe('BLOCKED');
    expect((await command(f.auth, match, { type: 'CORRECT_SCORE', segmentNumber: 2, homeScore: 3, awayScore: 4 })).status).toBe(409);
  });
  it('serializes stale writes and prevents cross-tenant/unassigned access', async () => {
    const f = await relayFixture(); const [row] = await fixtures(f); let match = await details(f.auth, row!.id);
    const stranger = await seedMember('OWNER', 'stranger@example.test'); const denied = bearer((await login(stranger.email, stranger.password)).token);
    await request(app).post(`/api/v1/admin/matches/${match.id}/relay`).set(denied).send({ expectedRevision: 0, command: lineup(match) }).expect(403);
    expect((await command(denied, match, lineup(match))).status).toBe(403);
    const scorer = await seedUser('scorer@example.test'); await grantMembership(f.owner.communityId, scorer.id, 'MEMBER');
    const scoringAuth = bearer((await login(scorer.email, scorer.password)).token);
    expect((await command(scoringAuth, match, lineup(match))).status).toBe(403);
    await f.send(`matches/${match.id}/assign-scorer`, { userId: scorer.id }); match = await details(f.auth, match.id);
    match = await play(scoringAuth, match, lineup(match));
    const results = await Promise.all([command(scoringAuth, match, { type: 'POINT', side: 'HOME' }), command(scoringAuth, match, { type: 'POINT', side: 'HOME' })]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(results.find((r) => r.status === 409)?.body.error.code).toBe('STALE_REVISION');
    expect((await details(f.auth, match.id)).relay?.homeScore).toBe(1);
  });
  it('advances a knockout winner once, freezes results and rejects all MatchSet escape paths', async () => {
    const f = await relayFixture(true); const rows = await fixtures(f);
    const semis = rows.filter((row) => row.roundNumber === 1); const final = rows.find((row) => row.roundNumber === 2)!;
    let match = await details(f.auth, semis[0]!.id);
    match = await play(f.auth, match, lineup(match));
    match = await play(f.auth, match, { type: 'CORRECT_SCORE', segmentNumber: 1, homeScore: 2, awayScore: 0 });
    match = await play(f.auth, match, lineup(match));
    match = await play(f.auth, match, { type: 'CORRECT_SCORE', segmentNumber: 2, homeScore: 4, awayScore: 0 });
    const advanced = await details(f.auth, final.id);
    expect([advanced.homeTeamId, advanced.awayTeamId]).toContain(match.homeTeamId);
    expect(advanced.relay?.state.configuration.checkpoints).toEqual([2, 4]);
    expect((await command(f.auth, match, { type: 'POINT', side: 'AWAY' })).status).toBe(409);
    expect((await command(f.auth, match, { type: 'CORRECT_SCORE', segmentNumber: 2, homeScore: 2, awayScore: 4 })).status).toBe(409);
    await request(app).post(`/api/v1/admin/matches/${match.id}/reopen`).set(f.auth).send({ reason: 'test' }).expect(409);
    await request(app).post(`/api/v1/admin/matches/${match.id}/correct`).set(f.auth).send({ sets: [], resultType: 'NORMAL', reason: 'test' }).expect(409);
    await request(app).post(`/api/v1/scorer/matches/${match.id}/sets`).set(f.auth).send({ expectedRevision: match.revision }).expect(409);
    expect(await connection.db.select().from(matchSets)).toHaveLength(0);
    expect(await connection.db.select().from(relaySegments).where(eq(relaySegments.matchId, match.id))).toHaveLength(2);
    const [persisted] = await connection.db.select().from(matches).where(eq(matches.id, match.id));
    await request(app).post(`/api/v1/admin/brackets/${persisted!.bracketId}/recompute`).set(f.auth).send({ reason: 'Rebuild' }).expect(409);
    expect(await details(f.auth, final.id)).toEqual(advanced);
  });
  it('preserves retirement scores and produces walkovers without synthetic segments', async () => {
    const f = await relayFixture(true); const rows = await fixtures(f); const semis = rows.filter((row) => row.roundNumber === 1);
    let first = await details(f.auth, semis[0]!.id); first = await play(f.auth, first, { type: 'WALKOVER', side: 'AWAY' });
    expect(first).toMatchObject({ resultType: 'WALKOVER', relay: { homeScore: 0, awayScore: 0, state: { segments: [] } } });
    let second = await details(f.auth, semis[1]!.id); second = await play(f.auth, second, lineup(second)); second = await play(f.auth, second, { type: 'POINT', side: 'HOME' }); second = await play(f.auth, second, { type: 'RETIRE', side: 'HOME' });
    expect(second).toMatchObject({ resultType: 'RETIREMENT', winnerTeamId: second.awayTeamId, relay: { homeScore: 1, awayScore: 0 } });
    expect((await command(f.auth, second, lineup(second))).status).toBe(409);
  });
});

// ---------------------------------------------------------------------------
// Phase S1: every schedule write goes through @tournament/scheduler, inside the
// tournament's schedule lock.
// ---------------------------------------------------------------------------

describe('scheduling safety (Phase S1)', { timeout: 60_000 }, () => {
  /** 02:00Z is 09.00 in the tournament's Asia/Jakarta timezone. */
  const at = (hhmm: string) => `2026-11-04T${hhmm}:00.000Z`;

  async function schedulingWorld() {
    const owner = await seedMember('OWNER', `sched-${randomUUID()}@example.test`);
    const headers = bearer((await login(owner.email, owner.password)).token);
    const tournamentId = randomUUID();
    // Phase S1's rules: no rest between a player's matches. Phase S2 tournaments default to
    // 20 minutes; the S2 tests below cover that.
    await connection.db.insert(tournaments).values({ id: tournamentId, communityId: owner.communityId, slug: `jadwal-${tournamentId}`, name: 'Jadwal Open', drawSeed: 1, matchDurationMinutes: 30, minRestMinutes: 0 });
    const court = { one: randomUUID(), two: randomUUID(), closed: randomUUID() };
    await connection.db.insert(courts).values([
      { id: court.one, tournamentId, name: 'Lapangan 1' },
      { id: court.two, tournamentId, name: 'Lapangan 2' },
      { id: court.closed, tournamentId, name: 'Lapangan 3', status: 'UNAVAILABLE' },
    ]);
    let matchNumber = 0;

    async function category(code: string, discipline: 'SINGLES' | 'DOUBLES', squad?: { rosterSize: number }) {
      const ids = { categoryId: randomUUID(), stageId: randomUUID(), groupId: randomUUID() };
      await connection.db.insert(tournamentCategories).values({
        id: ids.categoryId, tournamentId, name: code, code, discipline, format: 'GROUP_KNOCKOUT',
        ...(squad === undefined ? {} : { competitionMode: 'TEAM' as const, teamMatchFormat: 'NORMAL' as const, rosterSize: squad.rosterSize }),
      });
      await connection.db.insert(stages).values({ id: ids.stageId, categoryId: ids.categoryId, sequence: 1, name: 'Fase Grup', type: 'GROUP' });
      await connection.db.insert(groups).values({ id: ids.groupId, stageId: ids.stageId, categoryId: ids.categoryId, name: 'Grup A', displayOrder: 0 });
      return ids;
    }
    async function player(fullName: string) {
      const id = randomUUID();
      await connection.db.insert(players).values({ id, originCommunityId: owner.communityId, fullName });
      return id;
    }
    async function team(where: { categoryId: string }, displayName: string, playerIds: string[], roster = false) {
      const id = randomUUID();
      await connection.db.insert(teams).values({ id, categoryId: where.categoryId, displayName });
      const rows = playerIds.map((playerId, index) => ({ id: randomUUID(), teamId: id, categoryId: where.categoryId, playerId, position: index + 1 }));
      if (rows.length > 0) await (roster ? connection.db.insert(teamRosterMembers).values(rows) : connection.db.insert(teamMembers).values(rows));
      return id;
    }
    async function fixture(where: { categoryId: string; stageId: string; groupId: string }, homeTeamId: string, awayTeamId: string, roundNumber = 1) {
      const id = randomUUID();
      await connection.db.insert(matches).values({ id, tournamentId, ...where, roundNumber, roundLabel: `Putaran ${roundNumber}`, matchNumber: ++matchNumber, homeTeamId, awayTeamId, scoringRulesSnapshot: DEFAULT_EXAMPLE_CONFIGURATION.scoring });
      return id;
    }
    /** A TEAM NORMAL tie with `rubbers` rubbers, laid out as the draw lays one out. */
    async function tie(where: { categoryId: string; stageId: string; groupId: string }, homeTeamId: string, awayTeamId: string, rubbers = 3) {
      const id = await fixture(where, homeTeamId, awayTeamId);
      await connection.db.update(matches).set({ kind: 'TIE' }).where(eq(matches.id, id));
      const rubberIds = Array.from({ length: rubbers }, () => randomUUID());
      await connection.db.insert(matches).values(rubberIds.map((rubberId, index) => ({
        id: rubberId, tournamentId, categoryId: where.categoryId, stageId: where.stageId, kind: 'RUBBER' as const, parentMatchId: id,
        rubberNumber: index + 1, rubberDiscipline: 'SINGLES' as const, roundNumber: 1, roundLabel: `Putaran 1 · Partai ${index + 1}`,
        matchNumber, homeTeamId, awayTeamId, scoringRulesSnapshot: DEFAULT_EXAMPLE_CONFIGURATION.scoring,
      })));
      return { id, rubberIds };
    }
    const schedule = (matchId: string, body: { courtId?: string | null; scheduledAt?: string | null; expectedScheduleRevision?: number }, auth = headers) =>
      request(app).patch(`/api/v1/admin/matches/${matchId}/schedule`).set(auth).send(body);
    const auditOf = (entityId: string) => connection.db.select().from(auditLog).where(eq(auditLog.entityId, entityId));
    const rowOf = async (matchId: string) => (await connection.db.select().from(matches).where(eq(matches.id, matchId)))[0]!;
    return { owner, headers, tournamentId, court, category, player, team, fixture, tie, schedule, auditOf, rowOf };
  }

  async function eightTeamKnockout(world: Awaited<ReturnType<typeof schedulingWorld>>) {
    const configuration = {
      ...DEFAULT_EXAMPLE_CONFIGURATION,
      format: 'SINGLE_ELIMINATION' as const,
      groupStage: { ...DEFAULT_EXAMPLE_CONFIGURATION.groupStage, enabled: false },
      knockout: { ...DEFAULT_EXAMPLE_CONFIGURATION.knockout, seedingStrategy: 'STANDARD_SEEDED' as const },
    };
    const created = await request(app).post(`/api/v1/admin/tournaments/${world.tournamentId}/categories`).set(world.headers).send({ name: 'Tunggal Putra', code: 'TP', discipline: 'SINGLES', format: 'SINGLE_ELIMINATION', minTeams: 2, configuration });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const categoryId = created.body.data.id as string;
    await connection.db.insert(teams).values(Array.from({ length: 8 }, (_, index) => ({ id: randomUUID(), categoryId, displayName: `Unggulan ${index + 1}`, seed: index + 1 })));
    await request(app).post(`/api/v1/admin/tournaments/${world.tournamentId}/publish`).set(world.headers).send({}).expect(200);
    const knockout = ((await request(app).post(`/api/v1/admin/categories/${categoryId}/stages`).set(world.headers).send({})).body.data as Array<{ id: string; type: string }>).find((stage) => stage.type === 'KNOCKOUT')!;
    await request(app).post(`/api/v1/admin/stages/${knockout.id}/activate`).set(world.headers).send({}).expect(200);
    const generated = await request(app).post(`/api/v1/admin/stages/${knockout.id}/bracket/generate`).set(world.headers).send({});
    expect(generated.status, JSON.stringify(generated.body)).toBe(200);
    const rows = (generated.body.data.matches as Array<{ id: string; roundNumber: number; matchNumber: number }>).sort((a, b) => a.matchNumber - b.matchNumber);
    return {
      categoryId,
      quarterFinals: rows.filter((row) => row.roundNumber === 1).map((row) => row.id),
      semiFinals: rows.filter((row) => row.roundNumber === 2).map((row) => row.id),
      final: rows.find((row) => row.roundNumber === 3)!.id,
    };
  }

  const autoSchedule = (world: { headers: Record<string, string> }, categoryId: string, courtIds: string[]) =>
    request(app).post(`/api/v1/admin/categories/${categoryId}/schedule/auto`).set(world.headers).send({ startAt: at('02:00'), matchDurationMinutes: 30, bufferMinutes: 0, courtIds });

  it('refuses the old auto-schedule layout that puts a team of a three-team group on two courts at once, writing nothing', async () => {
    const world = await schedulingWorld();
    const singles = await world.category('TS', 'SINGLES');
    const [a, b, c] = await Promise.all(['A', 'B', 'C'].map(async (name) => world.team(singles, `Tim ${name}`, [await world.player(`Pemain ${name}`)])));
    // The circle method's order for three teams: one match a round, every pair sharing a team.
    const ids = [await world.fixture(singles, a!, b!, 1), await world.fixture(singles, a!, c!, 2), await world.fixture(singles, b!, c!, 3)];

    const refused = await autoSchedule(world, singles.categoryId, [world.court.one, world.court.two]);
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('TEAM_ALREADY_PLAYING');
    expect(refused.body.error.message).toContain('Jadwal otomatis tidak disimpan');
    expect(refused.body.error.details.violations).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'PARTICIPANT_OVERLAP', matchIds: [ids[0], ids[1]].sort() })]));
    for (const id of ids) {
      expect(await world.rowOf(id)).toMatchObject({ courtId: null, scheduledAt: null, revision: 0 });
      expect(await world.auditOf(id)).toEqual([]);
    }

    // One court lays them out one after another: valid, written, and audited per match.
    const accepted = await autoSchedule(world, singles.categoryId, [world.court.one]);
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    expect(accepted.body.data.map((match: { scheduledAt: string }) => match.scheduledAt)).toEqual([at('02:00'), at('02:30'), at('03:00')]);
    for (const id of ids) expect((await world.auditOf(id)).map((entry) => entry.action)).toEqual(['AUTO_SCHEDULE']);
  });

  it('keeps an eight-team knockout in order: feeders first, and never a round on top of the one before it', async () => {
    const world = await schedulingWorld();
    const extra = [randomUUID(), randomUUID()];
    await connection.db.insert(courts).values(extra.map((id, index) => ({ id, tournamentId: world.tournamentId, name: `Lapangan ${index + 4}` })));
    const bracket = await eightTeamKnockout(world);

    // Four courts: the final lands in the same slot as the semi-finals.
    const crowded = await autoSchedule(world, bracket.categoryId, [world.court.one, world.court.two, ...extra]);
    expect(crowded.status).toBe(409);
    expect(crowded.body.error.code).toBe('SCHEDULE_CONFLICT');
    expect(crowded.body.error.details.violations).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'DEPENDENCY_ORDER', matchIds: expect.arrayContaining([bracket.final]) })]));
    expect((await world.rowOf(bracket.final)).scheduledAt).toBeNull();

    // The final cannot get a time before the semi-finals have one.
    const early = await world.schedule(bracket.final, { courtId: world.court.one, scheduledAt: at('06:00') });
    expect(early.status).toBe(409);
    expect(early.body.error).toMatchObject({ code: 'SCHEDULE_CONFLICT', message: expect.stringContaining('baru bisa diberi jam setelah pertandingan') });

    // Two courts: quarter-finals 09.00/09.30, semi-finals 10.00, final 10.30 — valid.
    const laidOut = await autoSchedule(world, bracket.categoryId, [world.court.one, world.court.two]);
    expect(laidOut.status, JSON.stringify(laidOut.body)).toBe(200);
    expect((await world.rowOf(bracket.final)).courtId).toBe(world.court.one);

    // Moving the final into the semi-finals' half hour — on a free court, so the order
    // rule is all that stands in the way — is refused, naming the earliest start.
    const overlapping = await world.schedule(bracket.final, { courtId: extra[0]!, scheduledAt: at('03:15') });
    expect(overlapping.status).toBe(409);
    expect(overlapping.body.error).toMatchObject({ code: 'SCHEDULE_CONFLICT', message: expect.stringContaining('paling cepat pukul 10.30') });
    // So is taking a semi-final's time away while the final waits on it.
    const cleared = await world.schedule(bracket.semiFinals[0]!, { scheduledAt: null });
    expect(cleared.status).toBe(409);
    expect(cleared.body.error.message).toContain('tidak bisa dikosongkan');
    // A finished feeder no longer constrains the final.
    for (const id of [...bracket.quarterFinals, ...bracket.semiFinals]) {
      const match = await world.rowOf(id);
      await request(app).post(`/api/v1/scorer/matches/${id}/walkover`).set(world.headers).send({ walkoverAgainstTeamId: match.awayTeamId ?? match.homeTeamId, expectedRevision: match.revision }).expect(200);
    }
    expect((await world.schedule(bracket.final, { scheduledAt: at('02:00') })).status).toBe(200);
  });

  it('finds a player in singles and doubles at once, though the two entries are different teams', async () => {
    const world = await schedulingWorld();
    const [ms, md] = [await world.category('MS', 'SINGLES'), await world.category('MD', 'DOUBLES')];
    const [budi, andi, citra, dodi, eko] = await Promise.all(['Budi', 'Andi', 'Citra', 'Dodi', 'Eko'].map((name) => world.player(name)));
    const singles = await world.fixture(ms, await world.team(ms, 'Budi', [budi!]), await world.team(ms, 'Andi', [andi!]));
    const doubles = await world.fixture(md, await world.team(md, 'Budi/Citra', [budi!, citra!]), await world.team(md, 'Dodi/Eko', [dodi!, eko!]));

    await world.schedule(singles, { courtId: world.court.one, scheduledAt: at('02:00') }).expect(200);
    const clash = await world.schedule(doubles, { courtId: world.court.two, scheduledAt: at('02:15') });
    expect(clash.status).toBe(409);
    expect(clash.body.error).toMatchObject({ code: 'TEAM_ALREADY_PLAYING', message: expect.stringContaining('Pemain Budi sudah dijadwalkan di pertandingan #1 (MS)') });
    expect(clash.body.error.details.violations[0]).toMatchObject({ code: 'PARTICIPANT_OVERLAP', playerIds: [budi] });
    expect((await world.rowOf(doubles)).scheduledAt).toBeNull();
    // Back to back is fine: intervals are half-open.
    expect((await world.schedule(doubles, { courtId: world.court.two, scheduledAt: at('02:30') })).status).toBe(200);
  });

  it('finds doubles partners who are booked together in another category', async () => {
    const world = await schedulingWorld();
    const [md, xd] = [await world.category('MD', 'DOUBLES'), await world.category('XD', 'DOUBLES')];
    const [gita, hadi, indra, joko, kiki, lina] = await Promise.all(['Gita', 'Hadi', 'Indra', 'Joko', 'Kiki', 'Lina'].map((name) => world.player(name)));
    const menDoubles = await world.fixture(md, await world.team(md, 'Hadi/Indra', [hadi!, indra!]), await world.team(md, 'Joko/Kiki', [joko!, kiki!]));
    const mixed = await world.fixture(xd, await world.team(xd, 'Hadi/Gita', [hadi!, gita!]), await world.team(xd, 'Indra/Lina', [indra!, lina!]));

    await world.schedule(menDoubles, { courtId: world.court.one, scheduledAt: at('02:00') }).expect(200);
    const clash = await world.schedule(mixed, { courtId: world.court.two, scheduledAt: at('02:00') });
    expect(clash.status).toBe(409);
    // Both partners are named in the one violation for this pair of matches.
    expect(clash.body.error.details.violations).toHaveLength(1);
    expect([...clash.body.error.details.violations[0].playerIds].sort()).toEqual([hadi, indra].sort());
  });

  it('reserves a TEAM tie for all its rubbers and its whole squad roster, and its rubbers follow it', async () => {
    const world = await schedulingWorld();
    const squads = await world.category('BRG', 'DOUBLES', { rosterSize: 4 });
    const singles = await world.category('MS', 'SINGLES');
    const roster = await Promise.all(Array.from({ length: 8 }, (_, index) => world.player(`Skuad ${index}`)));
    const home = await world.team(squads, 'Skuad Merah', roster.slice(0, 4), true);
    const away = await world.team(squads, 'Skuad Biru', roster.slice(4), true);
    const tie = await world.tie(squads, home, away, 3);
    // A squad member also entered in singles.
    const single = await world.fixture(singles, await world.team(singles, 'Skuad 0', [roster[0]!]), await world.team(singles, 'Lawan', [await world.player('Lawan')]));

    await world.schedule(tie.id, { courtId: world.court.one, scheduledAt: at('02:00') }).expect(200);
    // Three rubbers of 30 minutes: the court is taken until 10.30, not 09.30.
    const sameCourt = await world.schedule(single, { courtId: world.court.one, scheduledAt: at('03:00') });
    expect(sameCourt.status).toBe(409);
    expect(sameCourt.body.error.message).toContain('Pertandingan beregu itu diperkirakan 90 menit (3 partai berurutan)');
    // And the squad member is not free until then either, on any court.
    const otherCourt = await world.schedule(single, { courtId: world.court.two, scheduledAt: at('03:00') });
    expect(otherCourt.status).toBe(409);
    expect(otherCourt.body.error).toMatchObject({ code: 'TEAM_ALREADY_PLAYING', message: expect.stringContaining('Pemain Skuad 0') });
    expect((await world.schedule(single, { courtId: world.court.one, scheduledAt: at('03:30') })).status).toBe(200);

    // Rubbers inherit the tie's booking and cannot be booked on their own.
    for (const rubberId of tie.rubberIds) expect(await world.rowOf(rubberId)).toMatchObject({ courtId: world.court.one });
    expect((await world.schedule(tie.rubberIds[0]!, { scheduledAt: at('05:00') })).status).toBe(409);
  });

  it('schedules a relay match like any fixture, and freezes it once a segment is under way', async () => {
    const f = await relayFixture();
    const [relay] = await fixtures(f);
    const court = await f.send(`tournaments/${f.tournamentId}/courts`, { name: 'Lapangan Estafet' });
    const booked = await request(app).patch(`/api/v1/admin/matches/${relay!.id}/schedule`).set(f.auth).send({ courtId: court.id, scheduledAt: at('02:00') });
    expect(booked.status, JSON.stringify(booked.body)).toBe(200);
    const detail = await details(f.auth, relay!.id);
    expect(detail).toMatchObject({ courtId: court.id, scheduledAt: at('02:00'), status: 'SCHEDULED' });
    expect(detail.relay).not.toBeNull();

    await play(f.auth, detail, lineup(detail));
    const moved = await request(app).patch(`/api/v1/admin/matches/${relay!.id}/schedule`).set(f.auth).send({ scheduledAt: at('04:00') });
    expect(moved.status).toBe(409);
    expect(moved.body.error.code).toBe('INVALID_MATCH_TRANSITION');
  });

  it('refuses to move an in-progress, completed or cancelled match, and leaves no audit trail for it', async () => {
    const world = await schedulingWorld();
    const singles = await world.category('MS', 'SINGLES');
    const teamIds = await Promise.all(['A', 'B', 'C', 'D'].map(async (name) => world.team(singles, name, [await world.player(name)])));
    const live = await world.fixture(singles, teamIds[0]!, teamIds[1]!);
    const done = await world.fixture(singles, teamIds[2]!, teamIds[3]!);
    await world.schedule(live, { courtId: world.court.one, scheduledAt: at('02:00') }).expect(200);
    await request(app).post(`/api/v1/scorer/matches/${live}/start`).set(world.headers).send({ expectedRevision: 1 }).expect(200);
    await request(app).post(`/api/v1/scorer/matches/${done}/walkover`).set(world.headers).send({ walkoverAgainstTeamId: teamIds[3], expectedRevision: 0 }).expect(200);

    for (const [id, message] of [[live, 'sedang berlangsung'], [done, 'sudah selesai atau dibatalkan']] as const) {
      const before = await world.rowOf(id);
      const audits = (await world.auditOf(id)).length;
      const refused = await world.schedule(id, { courtId: world.court.two, scheduledAt: at('05:00') });
      expect(refused.status).toBe(409);
      expect(refused.body.error).toMatchObject({ code: 'INVALID_MATCH_TRANSITION', message: expect.stringContaining(message) });
      const after = await world.rowOf(id);
      expect([after.courtId, after.scheduledAt, after.revision]).toEqual([before.courtId, before.scheduledAt, before.revision]);
      expect(await world.auditOf(id)).toHaveLength(audits);
    }
    // An unscheduled match can still be started: scheduling never blocks play.
    const unscheduled = await world.fixture(singles, teamIds[2]!, teamIds[0]!);
    await request(app).post(`/api/v1/scorer/matches/${live}/walkover`).set(world.headers).send({ walkoverAgainstTeamId: teamIds[1], expectedRevision: (await world.rowOf(live)).revision }).expect(200);
    await request(app).post(`/api/v1/scorer/matches/${unscheduled}/start`).set(world.headers).send({ expectedRevision: 0 }).expect(200);
  });

  it('only books courts of the match\'s own tournament, and keeps other communities out entirely', async () => {
    const world = await schedulingWorld();
    const singles = await world.category('MS', 'SINGLES');
    const match = await world.fixture(singles, await world.team(singles, 'A', [await world.player('A')]), await world.team(singles, 'B', [await world.player('B')]));
    // A court of another tournament in the same community.
    const otherTournament = randomUUID();
    const foreignCourt = randomUUID();
    await connection.db.insert(tournaments).values({ id: otherTournament, communityId: world.owner.communityId, slug: `lain-${otherTournament}`, name: 'Turnamen Lain', drawSeed: 1 });
    await connection.db.insert(courts).values({ id: foreignCourt, tournamentId: otherTournament, name: 'Lapangan Lain' });
    const foreign = await world.schedule(match, { courtId: foreignCourt, scheduledAt: at('02:00') });
    expect(foreign.status).toBe(404);
    expect(foreign.body.error).toMatchObject({ code: 'NOT_FOUND', message: 'Lapangan tidak ditemukan di turnamen ini.' });
    const closed = await world.schedule(match, { courtId: world.court.closed });
    expect(closed.body.error).toMatchObject({ code: 'COURT_UNAVAILABLE', message: expect.stringContaining('Lapangan 3 sedang ditutup') });

    // An admin of another community can neither book the match nor auto-schedule the category.
    const outsider = await seedMember('ADMIN', `outsider-${randomUUID()}@example.test`);
    const outsiderAuth = bearer((await login(outsider.email, outsider.password)).token);
    expect((await world.schedule(match, { courtId: world.court.one, scheduledAt: at('02:00') }, outsiderAuth)).status).toBe(403);
    expect((await request(app).post(`/api/v1/admin/categories/${singles.categoryId}/schedule/auto`).set(outsiderAuth).send({ startAt: at('02:00'), matchDurationMinutes: 30, bufferMinutes: 0, courtIds: [world.court.one] })).status).toBe(403);
    expect(await world.rowOf(match)).toMatchObject({ courtId: null, scheduledAt: null });
    expect(await world.auditOf(match)).toEqual([]);
  });

  it('audits a booking with who, what, before and after, inside the same transaction', async () => {
    const world = await schedulingWorld();
    const singles = await world.category('MS', 'SINGLES');
    const match = await world.fixture(singles, await world.team(singles, 'A', [await world.player('A')]), await world.team(singles, 'B', [await world.player('B')]));
    await world.schedule(match, { courtId: world.court.one, scheduledAt: at('02:00') }).expect(200);
    await world.schedule(match, { scheduledAt: at('04:00') }).expect(200);
    const entries = (await world.auditOf(match)).sort((left, right) => left.occurredAt.localeCompare(right.occurredAt));
    expect(entries).toHaveLength(2);
    expect(entries[1]).toMatchObject({
      action: 'SCHEDULE', entityType: 'MATCH', entityId: match, tournamentId: world.tournamentId, categoryId: singles.categoryId,
      actorId: world.owner.id, actorRole: 'OWNER',
      beforeState: { courtId: world.court.one, scheduledAt: at('02:00') },
      afterState: expect.objectContaining({ courtId: world.court.one, scheduledAt: at('04:00'), participantCoverage: 'COMPLETE' }),
    });
    expect(entries[1]!.requestId).toEqual(expect.any(String));
  });

  it('publishes realtime changes only after commit, and nothing for a refused booking', async () => {
    const world = await schedulingWorld();
    const singles = await world.category('MS', 'SINGLES');
    const teamIds = await Promise.all(['A', 'B', 'C'].map(async (name) => world.team(singles, name, [await world.player(name)])));
    const first = await world.fixture(singles, teamIds[0]!, teamIds[1]!);
    const second = await world.fixture(singles, teamIds[0]!, teamIds[2]!);
    const seen: Array<{ matchId: string; scheduledAt: string | null }> = [];
    const recorder = {
      tournamentChanged: async () => undefined,
      categoryChanged: async () => undefined,
      // Read through the pool, outside the request's transaction: only committed data is visible.
      matchChanged: async (matchId: string) => { seen.push({ matchId, scheduledAt: (await world.rowOf(matchId)).scheduledAt }); },
    };
    const observed = createApp(createApplicationContext(config, connection.db, connection, recorder));
    await request(observed).patch(`/api/v1/admin/matches/${first}/schedule`).set(world.headers).send({ courtId: world.court.one, scheduledAt: at('02:00') }).expect(200);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.matchId).toBe(first);
    expect(seen[0]!.scheduledAt).not.toBeNull();
    const refused = await request(observed).patch(`/api/v1/admin/matches/${second}/schedule`).set(world.headers).send({ courtId: world.court.two, scheduledAt: at('02:00') });
    expect(refused.status).toBe(409);
    expect(seen).toHaveLength(1);
  });

  it('lets exactly one of two admins win a race for the same court or player, and audits only the winner', async () => {
    const world = await schedulingWorld();
    const colleague = await seedUser(`colleague-${randomUUID()}@example.test`);
    await grantMembership(world.owner.communityId, colleague.id, 'ADMIN');
    const colleagueAuth = bearer((await login(colleague.email, colleague.password)).token);
    const singles = await world.category('MS', 'SINGLES');
    const doubles = await world.category('MD', 'DOUBLES');

    for (let round = 0; round < 3; round += 1) {
      const teamIds = await Promise.all([0, 1, 2, 3].map(async (index) => world.team(singles, `R${round}-${index}`, [await world.player(`R${round} Pemain ${index}`)])));
      const left = await world.fixture(singles, teamIds[0]!, teamIds[1]!);
      const right = await world.fixture(singles, teamIds[2]!, teamIds[3]!);
      const slot = at(`0${2 + round}:00`);
      const results = await Promise.all([
        world.schedule(left, { courtId: world.court.one, scheduledAt: slot }),
        world.schedule(right, { courtId: world.court.one, scheduledAt: slot }, colleagueAuth),
      ]);
      expect(results.map((response) => response.status).sort()).toEqual([200, 409]);
      expect(results.find((response) => response.status === 409)!.body.error.code).toBe('COURT_OCCUPIED');
      const booked = await connection.db.select().from(matches).where(and(eq(matches.courtId, world.court.one), eq(matches.scheduledAt, slot)));
      expect(booked).toHaveLength(1);
      expect((await world.auditOf(left)).length + (await world.auditOf(right)).length).toBe(1);
    }

    // The same race for one player across two categories, on two different courts.
    const shared = await world.player('Pemain Bersama');
    const single = await world.fixture(singles, await world.team(singles, 'Bersama', [shared]), await world.team(singles, 'Lawan 1', [await world.player('Lawan 1')]));
    const pair = await world.fixture(doubles, await world.team(doubles, 'Bersama/Teman', [shared, await world.player('Teman')]), await world.team(doubles, 'Lawan 2', [await world.player('Lawan 2a'), await world.player('Lawan 2b')]));
    const results = await Promise.all([
      world.schedule(single, { courtId: world.court.one, scheduledAt: at('08:00') }),
      world.schedule(pair, { courtId: world.court.two, scheduledAt: at('08:00') }, colleagueAuth),
    ]);
    expect(results.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(results.find((response) => response.status === 409)!.body.error.code).toBe('TEAM_ALREADY_PLAYING');
    expect([(await world.rowOf(single)).scheduledAt, (await world.rowOf(pair)).scheduledAt].filter((value) => value !== null)).toHaveLength(1);
    expect((await world.auditOf(single)).length + (await world.auditOf(pair)).length).toBe(1);
  });

  // -------------------------------------------------------------------------
  // Phase S2: persisted scheduling inputs, locks, drafts and the schedule revision.
  // -------------------------------------------------------------------------
  describe('Phase S2: scheduling inputs', () => {
    type World = Awaited<ReturnType<typeof schedulingWorld>>;
    const scheduling = (world: World) => request(app).get(`/api/v1/admin/tournaments/${world.tournamentId}/scheduling`).set(world.headers);
    const revisionOf = async (tournamentId: string) => (await connection.db.select({ revision: tournaments.scheduleRevision }).from(tournaments).where(eq(tournaments.id, tournamentId)))[0]!.revision;
    async function singlesPair(world: World, names: [string, string], category?: { categoryId: string; stageId: string; groupId: string }) {
      const where = category ?? await world.category(`C${randomUUID().slice(0, 4).toUpperCase()}`, 'SINGLES');
      const ids = await Promise.all(names.map((name) => world.player(name)));
      return { where, playerIds: ids, match: await world.fixture(where, await world.team(where, names[0], [ids[0]!]), await world.team(where, names[1], [ids[1]!])) };
    }

    it('persists rest and buffer settings, enforces them, and moves the revision only when they change', async () => {
      const world = await schedulingWorld();
      // A tournament created through the API starts with the Phase S2 defaults.
      const created = await request(app).post('/api/v1/admin/tournaments').set(world.headers).send({ name: 'Baru', slug: `baru-${randomUUID()}`, communityId: world.owner.communityId });
      const fresh = await request(app).get(`/api/v1/admin/tournaments/${created.body.data.id as string}/scheduling`).set(world.headers);
      expect(fresh.body.data).toMatchObject({ minRestMinutes: 20, bufferMinutes: 0, scheduleRevision: 0, sessions: [], courtUnavailability: [] });

      const ms = await world.category('MS', 'SINGLES');
      const md = await world.category('MD', 'DOUBLES');
      const budi = await world.player('Budi');
      const first = await world.fixture(ms, await world.team(ms, 'Budi', [budi]), await world.team(ms, 'Andi', [await world.player('Andi')]));
      // Budi again, in doubles: rest is per player, across categories.
      const second = await world.fixture(md, await world.team(md, 'Budi/Fajar', [budi, await world.player('Fajar')]), await world.team(md, 'Citra/Gita', [await world.player('Citra'), await world.player('Gita')]));
      await world.schedule(first, { courtId: world.court.one, scheduledAt: at('02:00') }).expect(200);

      const before = await revisionOf(world.tournamentId);
      const stale = await request(app).patch(`/api/v1/admin/tournaments/${world.tournamentId}/scheduling`).set(world.headers).send({ minRestMinutes: 20, expectedScheduleRevision: before + 5 });
      expect(stale.status).toBe(409);
      expect(stale.body.error.code).toBe('STALE_REVISION');
      expect((await request(app).patch(`/api/v1/admin/tournaments/${world.tournamentId}/scheduling`).set(world.headers).send({ minRestMinutes: 601 })).status).toBe(400);
      const updated = await request(app).patch(`/api/v1/admin/tournaments/${world.tournamentId}/scheduling`).set(world.headers).send({ minRestMinutes: 20, bufferMinutes: 10, expectedScheduleRevision: before });
      expect(updated.status, JSON.stringify(updated.body)).toBe(200);
      expect(updated.body.data).toMatchObject({ minRestMinutes: 20, bufferMinutes: 10, scheduleRevision: before + 1 });
      expect((await world.auditOf(world.tournamentId)).map((entry) => entry.action)).toContain('UPDATE_SCHEDULING_SETTINGS');

      // Budi needs 20 minutes after 09.30; the court needs 10 minutes after any match.
      const rested = await world.schedule(second, { courtId: world.court.two, scheduledAt: at('02:40') });
      expect(rested.status).toBe(409);
      expect(rested.body.error).toMatchObject({ code: 'SCHEDULE_CONFLICT', message: expect.stringContaining('butuh istirahat minimal 20 menit') });
      const other = await singlesPair(world, ['Dodi', 'Eko'], ms);
      const changeover = await world.schedule(other.match, { courtId: world.court.one, scheduledAt: at('02:35') });
      expect(changeover.body.error).toMatchObject({ code: 'COURT_OCCUPIED', message: expect.stringContaining('butuh jeda 10 menit') });
      expect((await world.schedule(other.match, { courtId: world.court.one, scheduledAt: at('02:40') })).status).toBe(200);
      expect((await world.schedule(second, { courtId: world.court.two, scheduledAt: at('02:50') })).status).toBe(200);
    });

    it('captures each booking\'s duration from its category, falling back to the tournament, and keeps it', async () => {
      const world = await schedulingWorld();
      // Category reads include the effective configuration, so give this tournament one.
      await connection.db.insert(tournamentConfigurations).values({
        id: randomUUID(), tournamentId: world.tournamentId, categoryId: null, version: 1,
        format: DEFAULT_EXAMPLE_CONFIGURATION.format, groupStage: DEFAULT_EXAMPLE_CONFIGURATION.groupStage,
        qualification: DEFAULT_EXAMPLE_CONFIGURATION.qualification, knockout: DEFAULT_EXAMPLE_CONFIGURATION.knockout,
        scoring: DEFAULT_EXAMPLE_CONFIGURATION.scoring, standings: DEFAULT_EXAMPLE_CONFIGURATION.standings, draw: DEFAULT_EXAMPLE_CONFIGURATION.draw,
      });
      const md = await world.category('MD', 'DOUBLES');
      const first = await singlesPair(world, ['A', 'B'], md);
      const fallback = await singlesPair(world, ['C', 'D']);
      // The category's estimate is a scheduling input: editable after the draw, unlike its name.
      await connection.db.update(tournamentCategories).set({ status: 'GROUP_STAGE' }).where(eq(tournamentCategories.id, md.categoryId));
      expect((await request(app).patch(`/api/v1/admin/categories/${md.categoryId}`).set(world.headers).send({ name: 'Ganda' })).body.error.code).toBe('CONFIGURATION_LOCKED');
      const revision = await revisionOf(world.tournamentId);
      const changed = await request(app).patch(`/api/v1/admin/categories/${md.categoryId}`).set(world.headers).send({ matchDurationMinutes: 45 });
      expect(changed.status, JSON.stringify(changed.body)).toBe(200);
      expect(changed.body.data.matchDurationMinutes).toBe(45);
      expect(await revisionOf(world.tournamentId)).toBe(revision + 1);

      await world.schedule(first.match, { courtId: world.court.one, scheduledAt: at('02:00') }).expect(200);
      await world.schedule(fallback.match, { courtId: world.court.two, scheduledAt: at('02:00') }).expect(200);
      expect((await request(app).get(`/api/v1/admin/matches/${first.match}`).set(world.headers)).body.data.plannedDurationMinutes).toBe(45);
      expect((await world.rowOf(fallback.match)).plannedDurationMinutes).toBe(30);

      // A longer estimate later never stretches a booking already made…
      await request(app).patch(`/api/v1/admin/categories/${md.categoryId}`).set(world.headers).send({ matchDurationMinutes: 90 }).expect(200);
      expect((await world.rowOf(first.match)).plannedDurationMinutes).toBe(45);
      const next = await singlesPair(world, ['E', 'F'], md);
      expect((await world.schedule(next.match, { courtId: world.court.one, scheduledAt: at('02:45') })).status).toBe(200);
      // …while the new booking captures the new one (90 minutes: until 11.15).
      expect((await world.rowOf(next.match)).plannedDurationMinutes).toBe(90);
      const after = await singlesPair(world, ['G', 'H'], md);
      expect((await world.schedule(after.match, { courtId: world.court.one, scheduledAt: at('04:00') })).body.error.code).toBe('COURT_OCCUPIED');
    });

    it('reads a booking made before Phase S2 with the documented fallback: the current estimate', async () => {
      const world = await schedulingWorld();
      const legacy = await singlesPair(world, ['A', 'B']);
      // Written the way a pre-0016 booking looks: court and time, no duration snapshot.
      await connection.db.update(matches).set({ courtId: world.court.one, scheduledAt: at('02:00') }).where(eq(matches.id, legacy.match));
      const newcomer = await singlesPair(world, ['C', 'D']);
      expect((await world.schedule(newcomer.match, { courtId: world.court.one, scheduledAt: at('02:20') })).body.error.code).toBe('COURT_OCCUPIED');
      expect((await world.schedule(newcomer.match, { courtId: world.court.one, scheduledAt: at('02:30') })).status).toBe(200);
      expect((await world.rowOf(legacy.match)).plannedDurationMinutes).toBeNull();
      expect((await request(app).get(`/api/v1/admin/matches/${legacy.match}`).set(world.headers)).body.data.plannedDurationMinutes).toBeNull();
    });

    it('keeps sessions apart, refuses bookings outside them, and reports older bookings left outside', async () => {
      const world = await schedulingWorld();
      const early = await singlesPair(world, ['A', 'B']);
      await world.schedule(early.match, { courtId: world.court.one, scheduledAt: at('00:00') }).expect(200);
      const sessions = `/api/v1/admin/tournaments/${world.tournamentId}/sessions`;
      // Day one: 08.00–12.00 and 13.00–17.00 WIB (a lunch break); day two: 08.00–12.00.
      await request(app).post(sessions).set(world.headers).send({ label: 'Hari 1 pagi', startsAt: '2026-11-04T01:00:00Z', endsAt: '2026-11-04T05:00:00Z' }).expect(201);
      await request(app).post(sessions).set(world.headers).send({ label: 'Hari 1 sore', startsAt: '2026-11-04T06:00:00Z', endsAt: '2026-11-04T10:00:00Z' }).expect(201);
      const dayTwo = await request(app).post(sessions).set(world.headers).send({ label: 'Hari 2 pagi', startsAt: '2026-11-05T01:00:00Z', endsAt: '2026-11-05T05:00:00Z' });
      expect(dayTwo.status).toBe(201);
      expect(dayTwo.body.data.sessions.map((session: { label: string }) => session.label)).toEqual(['Hari 1 pagi', 'Hari 1 sore', 'Hari 2 pagi']);
      // The 07.00 booking was made before any session existed: reported, never moved.
      expect(dayTwo.body.data.bookingsOutsideSessions).toEqual([expect.objectContaining({ matchId: early.match })]);
      expect((await world.rowOf(early.match)).scheduledAt).not.toBeNull();

      const overlapping = await request(app).post(sessions).set(world.headers).send({ label: 'Tumpang', startsAt: '2026-11-04T04:30:00Z', endsAt: '2026-11-04T06:30:00Z' });
      expect(overlapping.status).toBe(409);
      expect(overlapping.body.error).toMatchObject({ code: 'SCHEDULE_CONFLICT', message: expect.stringContaining('bertabrakan dengan sesi') });
      expect((await request(app).post(sessions).set(world.headers).send({ label: 'Mundur', startsAt: '2026-11-04T05:00:00Z', endsAt: '2026-11-04T04:00:00Z' })).status).toBe(400);

      const match = await singlesPair(world, ['C', 'D']);
      const inBreak = await world.schedule(match.match, { courtId: world.court.two, scheduledAt: at('05:15') });
      expect(inBreak.body.error).toMatchObject({ code: 'SCHEDULE_CONFLICT', message: expect.stringContaining('di luar sesi turnamen') });
      expect((await world.schedule(match.match, { courtId: world.court.two, scheduledAt: '2026-11-05T02:00:00.000Z' })).status).toBe(200);

      // Editing and removing sessions follow the same rules and each moves the revision.
      const revision = await revisionOf(world.tournamentId);
      const lunch = dayTwo.body.data.sessions.find((session: { label: string }) => session.label === 'Hari 1 sore').id as string;
      expect((await request(app).patch(`/api/v1/admin/sessions/${lunch}`).set(world.headers).send({ startsAt: '2026-11-04T04:00:00Z' })).status).toBe(409);
      const moved = await request(app).patch(`/api/v1/admin/sessions/${lunch}`).set(world.headers).send({ startsAt: '2026-11-04T05:00:00Z', expectedScheduleRevision: revision });
      expect(moved.status, JSON.stringify(moved.body)).toBe(200);
      const removed = await request(app).delete(`/api/v1/admin/sessions/${lunch}`).set(world.headers);
      expect(removed.status).toBe(200);
      expect(removed.body.data.sessions).toHaveLength(2);
      expect(await revisionOf(world.tournamentId)).toBe(revision + 2);
    });

    it('records court closures, reports bookings they hit without moving them, and refuses new bookings into them', async () => {
      const world = await schedulingWorld();
      const booked = await singlesPair(world, ['A', 'B']);
      await world.schedule(booked.match, { courtId: world.court.one, scheduledAt: at('05:00') }).expect(200);
      const closure = await request(app).post(`/api/v1/admin/courts/${world.court.one}/unavailability`).set(world.headers).send({ startsAt: '2026-11-04T05:00:00Z', endsAt: '2026-11-04T06:00:00Z', reason: 'Perbaikan lampu' });
      expect(closure.status, JSON.stringify(closure.body)).toBe(201);
      const window = closure.body.data.courtUnavailability[0];
      expect(window).toMatchObject({ courtId: world.court.one, reason: 'Perbaikan lampu', createdBy: world.owner.id, conflicts: [expect.objectContaining({ matchId: booked.match })] });
      expect((await world.rowOf(booked.match)).scheduledAt).not.toBeNull();

      const another = await singlesPair(world, ['C', 'D']);
      const refused = await world.schedule(another.match, { courtId: world.court.one, scheduledAt: at('05:30') });
      expect(refused.status).toBe(409);
      expect(refused.body.error).toMatchObject({ code: 'COURT_UNAVAILABLE', message: expect.stringContaining('Perbaikan lampu') });
      // The court's own status is untouched: other times are fine.
      expect((await world.schedule(another.match, { courtId: world.court.one, scheduledAt: at('06:00') })).status).toBe(200);
      expect((await request(app).get(`/api/v1/admin/tournaments/${world.tournamentId}/courts`).set(world.headers)).body.data.find((court: { id: string }) => court.id === world.court.one).status).toBe('AVAILABLE');

      expect((await request(app).delete(`/api/v1/admin/court-unavailability/${window.id as string}`).set(world.headers)).status).toBe(200);
      expect((await world.schedule(another.match, { courtId: world.court.one, scheduledAt: at('05:30') })).status).toBe(200);
      // A removed court cannot be closed.
      await request(app).delete(`/api/v1/admin/courts/${world.court.two}`).set(world.headers).expect(200);
      expect((await request(app).post(`/api/v1/admin/courts/${world.court.two}/unavailability`).set(world.headers).send({ startsAt: '2026-11-04T05:00:00Z', endsAt: '2026-11-04T06:00:00Z', reason: 'x' })).status).toBe(404);
    });

    it('pins a booking against every scheduling write until it is unlocked, and keeps scoring untouched', async () => {
      const world = await schedulingWorld();
      const ms = await world.category('MS', 'SINGLES');
      const pinned = await singlesPair(world, ['A', 'B'], ms);
      const free = await singlesPair(world, ['C', 'D'], ms);
      const lock = (id: string, auth = world.headers) => request(app).post(`/api/v1/admin/matches/${id}/schedule-lock`).set(auth).send({});
      const unlock = (id: string) => request(app).delete(`/api/v1/admin/matches/${id}/schedule-lock`).set(world.headers);

      expect((await lock(pinned.match)).body.error).toMatchObject({ code: 'VALIDATION_FAILED', message: expect.stringContaining('lapangan dan jam') });
      await world.schedule(pinned.match, { courtId: world.court.one, scheduledAt: at('03:00') }).expect(200);
      const revision = await revisionOf(world.tournamentId);
      const matchRevision = (await world.rowOf(pinned.match)).revision;
      const locked = await lock(pinned.match);
      expect(locked.status, JSON.stringify(locked.body)).toBe(200);
      expect(locked.body.data).toMatchObject({ matchId: pinned.match, scheduleLockedBy: world.owner.id, scheduleRevision: revision + 1 });
      expect((await world.rowOf(pinned.match)).revision).toBe(matchRevision); // scoring revision untouched
      expect((await lock(pinned.match)).body.data.scheduleRevision).toBe(revision + 1); // already locked: no change

      const moved = await world.schedule(pinned.match, { scheduledAt: at('04:00') });
      expect(moved.status).toBe(409);
      expect(moved.body.error).toMatchObject({ code: 'SCHEDULE_LOCKED', message: expect.stringContaining('dikunci') });
      // Auto-schedule leaves the pinned match where it is and plans around it.
      const auto = await request(app).post(`/api/v1/admin/categories/${ms.categoryId}/schedule/auto`).set(world.headers).send({ startAt: at('03:00'), matchDurationMinutes: 30, bufferMinutes: 0, courtIds: [world.court.one] });
      expect(auto.status).toBe(409);
      expect(auto.body.error.code).toBe('COURT_OCCUPIED');
      const around = await request(app).post(`/api/v1/admin/categories/${ms.categoryId}/schedule/auto`).set(world.headers).send({ startAt: at('03:30'), matchDurationMinutes: 30, bufferMinutes: 0, courtIds: [world.court.one] });
      expect(around.status, JSON.stringify(around.body)).toBe(200);
      expect(await world.rowOf(pinned.match)).toMatchObject({ courtId: world.court.one, scheduledAt: expect.stringContaining('03:00:00') });
      expect((await world.rowOf(free.match)).scheduledAt).toEqual(expect.stringContaining('03:30:00'));

      const outsider = await seedMember('ADMIN', `lock-outsider-${randomUUID()}@example.test`);
      expect((await lock(free.match, bearer((await login(outsider.email, outsider.password)).token))).status).toBe(403);
      expect((await unlock(pinned.match)).body.data.scheduleLockedAt).toBeNull();
      expect((await world.schedule(pinned.match, { scheduledAt: at('04:00') })).status).toBe(200);
      expect((await world.auditOf(pinned.match)).map((entry) => entry.action)).toEqual(expect.arrayContaining(['SCHEDULE_LOCK', 'SCHEDULE_UNLOCK']));

      // Live matches cannot be locked: what is on court is already immutable.
      await request(app).post(`/api/v1/scorer/matches/${free.match}/start`).set(world.headers).send({ expectedRevision: (await world.rowOf(free.match)).revision }).expect(200);
      expect((await lock(free.match)).body.error.code).toBe('INVALID_MATCH_TRANSITION');
    });

    it('moves the schedule revision for scheduling inputs only, and refuses stale concurrent edits', async () => {
      const world = await schedulingWorld();
      const first = await singlesPair(world, ['A', 'B']);
      const second = await singlesPair(world, ['C', 'D']);
      const start = await revisionOf(world.tournamentId);
      await world.schedule(first.match, { courtId: world.court.one, scheduledAt: at('02:00') }).expect(200);
      expect(await revisionOf(world.tournamentId)).toBe(start + 1);
      await request(app).post(`/api/v1/admin/tournaments/${world.tournamentId}/courts`).set(world.headers).send({ name: 'Lapangan 9' }).expect(201);
      await request(app).patch(`/api/v1/admin/tournaments/${world.tournamentId}`).set(world.headers).send({ matchDurationMinutes: 40 }).expect(200);
      await request(app).patch(`/api/v1/admin/courts/${world.court.two}`).set(world.headers).send({ status: 'UNAVAILABLE' }).expect(200);
      expect(await revisionOf(world.tournamentId)).toBe(start + 4);
      // Renaming a court, or scoring a match, is not a scheduling input.
      await request(app).patch(`/api/v1/admin/courts/${world.court.one}`).set(world.headers).send({ name: 'Lapangan Utama' }).expect(200);
      await request(app).post(`/api/v1/scorer/matches/${first.match}/start`).set(world.headers).send({}).expect(200);
      await request(app).post(`/api/v1/scorer/matches/${first.match}/sets/1/point`).set(world.headers).send({ team: 'HOME' }).expect(200);
      expect(await revisionOf(world.tournamentId)).toBe(start + 4);

      // Two admins edit against the same revision: the second is told it is stale.
      const colleague = await seedUser(`rev-colleague-${randomUUID()}@example.test`);
      await grantMembership(world.owner.communityId, colleague.id, 'ADMIN');
      const colleagueAuth = bearer((await login(colleague.email, colleague.password)).token);
      const expected = await revisionOf(world.tournamentId);
      const results = await Promise.all([
        world.schedule(second.match, { courtId: world.court.one, scheduledAt: at('06:00'), expectedScheduleRevision: expected }),
        request(app).post(`/api/v1/admin/tournaments/${world.tournamentId}/sessions`).set(colleagueAuth).send({ label: 'Sesi', startsAt: at('01:00'), endsAt: at('10:00'), expectedScheduleRevision: expected }),
      ]);
      const statuses = results.map((response) => response.status);
      expect(statuses.filter((status) => status === 200 || status === 201)).toHaveLength(1);
      expect(results.filter((response) => response.status === 409).map((response) => response.body.error.code)).toEqual(['STALE_REVISION']);
      expect(await revisionOf(world.tournamentId)).toBe(expected + 1);
    });

    it('keeps draft runs out of matches and the public schedule, freezes decided runs, and fences them by tenant', async () => {
      const world = await schedulingWorld();
      const draft = await singlesPair(world, ['A', 'B']);
      await connection.db.update(tournaments).set({ publishedAt: new Date().toISOString(), slug: `draf-${world.tournamentId}` }).where(eq(tournaments.id, world.tournamentId));
      const service = createSchedulingService(createApplicationContext(config, connection.db, connection));
      const actor: Principal = { id: world.owner.id, email: world.owner.email };
      const run = await service.createRun(world.tournamentId, {
        solver: 'manual-test@1', seed: 42, parameters: { courts: 1 }, metrics: { makespanMinutes: 30 }, violations: [],
        assignments: [{ matchId: draft.match, courtId: world.court.one, scheduledAt: at('02:00'), plannedDurationMinutes: 30 }],
      }, actor);
      expect(run).toMatchObject({ status: 'DRAFT', baseScheduleRevision: await revisionOf(world.tournamentId), current: true, inputHash: expect.stringMatching(/^[0-9a-f]{64}$/) });

      // The draft lives beside the schedule, never in it.
      expect(await world.rowOf(draft.match)).toMatchObject({ courtId: null, scheduledAt: null });
      const publicSchedule = await request(app).get(`/api/v1/public/tournaments/draf-${world.tournamentId}/schedule`);
      expect(publicSchedule.status).toBe(200);
      expect(publicSchedule.body.data.find((match: { id: string }) => match.id === draft.match)).toMatchObject({ courtId: null, scheduledAt: null });
      const read = await request(app).get(`/api/v1/admin/schedule-runs/${run.id}`).set(world.headers);
      expect(read.status).toBe(200);
      expect(read.body.data.assignments).toEqual([{ matchId: draft.match, courtId: world.court.one, scheduledAt: at('02:00'), plannedDurationMinutes: 30, locked: false }]);
      expect((await request(app).get(`/api/v1/admin/tournaments/${world.tournamentId}/schedule-runs`).set(world.headers)).body.data).toHaveLength(1);

      // Reproducible input: the same state hashes the same; a scheduling change makes the run stale.
      const again = await service.createRun(world.tournamentId, { solver: 'manual-test@1', seed: 42, parameters: {}, metrics: {}, violations: [], assignments: [] }, actor);
      expect(again.inputHash).toBe(run.inputHash);
      await world.schedule(draft.match, { courtId: world.court.two, scheduledAt: at('04:00') }).expect(200);
      expect((await request(app).get(`/api/v1/admin/schedule-runs/${run.id}`).set(world.headers)).body.data.current).toBe(false);

      // Decided once.
      expect((await service.discardRun(run.id, actor)).status).toBe('DISCARDED');
      await expect(service.discardRun(run.id, actor)).rejects.toMatchObject({ code: 'SCHEDULE_RUN_DISCARDED' });
      expect(() => assertScheduleRunTransition('APPLIED', 'DRAFT')).toThrow();
      expect(() => assertScheduleRunTransition('DISCARDED', 'APPLIED')).toThrow();
      expect(() => assertScheduleRunTransition('DRAFT', 'APPLIED')).not.toThrow();

      // Only open fixtures of this tournament, and a pinned one exactly as it stands.
      await expect(service.createRun(world.tournamentId, { solver: 's', seed: null, parameters: {}, metrics: {}, violations: [], assignments: [{ matchId: randomUUID(), courtId: null, scheduledAt: null, plannedDurationMinutes: null }] }, actor)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      await request(app).post(`/api/v1/admin/matches/${draft.match}/schedule-lock`).set(world.headers).send({}).expect(200);
      await expect(service.createRun(world.tournamentId, { solver: 's', seed: null, parameters: {}, metrics: {}, violations: [], assignments: [{ matchId: draft.match, courtId: world.court.one, scheduledAt: at('02:00'), plannedDurationMinutes: 30 }] }, actor)).rejects.toMatchObject({ code: 'SCHEDULE_LOCKED' });

      // Another community sees none of it.
      const outsider = await seedMember('ADMIN', `runs-outsider-${randomUUID()}@example.test`);
      const outsiderAuth = bearer((await login(outsider.email, outsider.password)).token);
      expect((await request(app).get(`/api/v1/admin/schedule-runs/${run.id}`).set(outsiderAuth)).status).toBe(403);
      expect((await request(app).get(`/api/v1/admin/tournaments/${world.tournamentId}/schedule-runs`).set(outsiderAuth)).status).toBe(403);
      expect((await request(app).get(`/api/v1/admin/tournaments/${world.tournamentId}/scheduling`).set(outsiderAuth)).status).toBe(403);
      expect((await request(app).patch(`/api/v1/admin/tournaments/${world.tournamentId}/scheduling`).set(outsiderAuth).send({ minRestMinutes: 0 })).status).toBe(403);
      expect((await request(app).post(`/api/v1/admin/tournaments/${world.tournamentId}/sessions`).set(outsiderAuth).send({ label: 'x', startsAt: at('01:00'), endsAt: at('02:00') })).status).toBe(403);
      expect((await request(app).post(`/api/v1/admin/courts/${world.court.one}/unavailability`).set(outsiderAuth).send({ startsAt: at('01:00'), endsAt: at('02:00'), reason: 'x' })).status).toBe(403);
      const settings = await scheduling(world);
      const sessionId = (await request(app).post(`/api/v1/admin/tournaments/${world.tournamentId}/sessions`).set(world.headers).send({ label: 'Sesi', startsAt: at('01:00'), endsAt: at('10:00') })).body.data.sessions[0].id as string;
      expect(settings.status).toBe(200);
      expect((await request(app).delete(`/api/v1/admin/sessions/${sessionId}`).set(outsiderAuth)).status).toBe(403);
    });
  });

  describe('Phase S3: generated draft runs', () => {
    type World = Awaited<ReturnType<typeof schedulingWorld>>;
    type RunAssignment = { matchId: string; courtId: string | null; scheduledAt: string | null; plannedDurationMinutes: number | null; locked: boolean };
    const revisionOf = async (tournamentId: string) => (await connection.db.select({ revision: tournaments.scheduleRevision }).from(tournaments).where(eq(tournaments.id, tournamentId)))[0]!.revision;
    const generate = (world: { tournamentId: string; headers: Record<string, string> }, body: Record<string, unknown> = {}) =>
      request(app).post(`/api/v1/admin/tournaments/${world.tournamentId}/schedule-runs`).set(world.headers).send({ startAt: at('00:00'), ...body });
    const session = async (world: { tournamentId: string; headers: Record<string, string> }, label: string, startsAt: string, endsAt: string) =>
      request(app).post(`/api/v1/admin/tournaments/${world.tournamentId}/sessions`).set(world.headers).send({ label, startsAt, endsAt }).expect(201);
    const assignmentOf = (assignments: RunAssignment[], matchId: string) => assignments.find((assignment) => assignment.matchId === matchId)!;
    const span = (assignment: RunAssignment) => ({ start: Date.parse(assignment.scheduledAt!), end: Date.parse(assignment.scheduledAt!) + assignment.plannedDurationMinutes! * 60_000 });

    /** Two categories sharing a player, a TEAM tie and an unrelated singles match. */
    async function multiCategory(world: World) {
      await connection.db.update(tournaments).set({ minRestMinutes: 20, scheduleBufferMinutes: 5 }).where(eq(tournaments.id, world.tournamentId));
      const ms = await world.category('MS', 'SINGLES');
      const md = await world.category('MD', 'DOUBLES');
      const bt = await world.category('BT', 'DOUBLES', { rosterSize: 3 });
      const budi = await world.player('Budi');
      const p = async (name: string) => world.player(name);
      const singles = await world.fixture(ms, await world.team(ms, 'Budi', [budi]), await world.team(ms, 'Andi', [await p('Andi')]));
      const doubles = await world.fixture(md, await world.team(md, 'Budi/Fajar', [budi, await p('Fajar')]), await world.team(md, 'Citra/Gita', [await p('Citra'), await p('Gita')]));
      const squadA = await Promise.all(['A1', 'A2', 'A3'].map(p));
      const squadB = await Promise.all(['B1', 'B2', 'B3'].map(p));
      const tie = await world.tie(bt, await world.team(bt, 'Skuad A', squadA, true), await world.team(bt, 'Skuad B', squadB, true));
      // A1 also plays singles: the tie's whole roster is busy for all three rubbers.
      const rosterSingles = await world.fixture(ms, await world.team(ms, 'A1', [squadA[0]!]), await world.team(ms, 'Eko', [await p('Eko')]), 2);
      return { singles, doubles, tie, rosterSingles, open: [singles, doubles, tie.id, rosterSingles] };
    }

    it('plans every open fixture into a valid DRAFT, never touching matches, the public schedule or the revision', async () => {
      const world = await schedulingWorld();
      const fixture = await multiCategory(world);
      await session(world, 'Pagi', at('01:00'), at('05:00'));
      await connection.db.update(tournaments).set({ publishedAt: new Date().toISOString(), slug: `s3-${world.tournamentId}` }).where(eq(tournaments.id, world.tournamentId));
      const revision = await revisionOf(world.tournamentId);

      const response = await generate(world);
      expect(response.status, JSON.stringify(response.body)).toBe(201);
      const run = response.body.data;
      expect(run).toMatchObject({ status: 'DRAFT', solver: 'greedy-local-search@1.1.0', seed: 1, baseScheduleRevision: revision, current: true });
      const metrics = generatedScheduleRunMetricsSchema.parse(run.metrics);
      expect(metrics).toMatchObject({ status: 'COMPLETE', valid: true, optimality: 'NOT_PROVEN', unscheduled: [] });
      expect(metrics.quality.final.placedItems).toBe(4);
      expect(run.violations.filter((entry: { severity: string }) => entry.severity === 'ERROR')).toEqual([]);

      // One entry per open fixture (rubbers ride on their tie), all inside the session.
      const assignments = run.assignments as RunAssignment[];
      expect(assignments.map((assignment) => assignment.matchId).sort()).toEqual([...fixture.open].sort());
      for (const assignment of assignments) {
        expect(assignment.courtId).not.toBeNull();
        expect(span(assignment).start).toBeGreaterThanOrEqual(Date.parse(at('01:00')));
        expect(span(assignment).end).toBeLessThanOrEqual(Date.parse(at('05:00')));
      }
      expect(assignmentOf(assignments, fixture.tie.id).plannedDurationMinutes).toBe(90);
      // Budi plays twice: 20 minutes' rest between. A1 is busy for the whole tie.
      const [first, second] = [span(assignmentOf(assignments, fixture.singles)), span(assignmentOf(assignments, fixture.doubles))].sort((left, right) => left.start - right.start);
      expect(second!.start - first!.end).toBeGreaterThanOrEqual(20 * 60_000);
      const tieSpan = span(assignmentOf(assignments, fixture.tie.id));
      const rosterSpan = span(assignmentOf(assignments, fixture.rosterSingles));
      expect(rosterSpan.start >= tieSpan.end + 20 * 60_000 || rosterSpan.end + 20 * 60_000 <= tieSpan.start).toBe(true);

      // Nothing real moved.
      for (const matchId of [...fixture.open, ...fixture.tie.rubberIds]) expect(await world.rowOf(matchId)).toMatchObject({ courtId: null, scheduledAt: null, revision: 0 });
      expect(await revisionOf(world.tournamentId)).toBe(revision);
      const publicSchedule = await request(app).get(`/api/v1/public/tournaments/s3-${world.tournamentId}/schedule`);
      expect(publicSchedule.status).toBe(200);
      for (const entry of publicSchedule.body.data as Array<{ courtId: string | null; scheduledAt: string | null }>) expect(entry).toMatchObject({ courtId: null, scheduledAt: null });
      expect((await world.auditOf(run.id)).map((entry) => entry.action)).toEqual(['CREATE_SCHEDULE_RUN']);

      // Deterministic: the same inputs and seed give the same plan.
      const again = (await generate(world)).body.data;
      expect(again.inputHash).toBe(run.inputHash);
      expect(again.assignments).toEqual(run.assignments);
      expect(again.metrics.inputFingerprint).toBe(run.metrics.inputFingerprint);
    });

    it('orders knockout rounds with rest between them and marks unknown participants as provisional', async () => {
      const world = await schedulingWorld();
      await connection.db.update(tournaments).set({ minRestMinutes: 15 }).where(eq(tournaments.id, world.tournamentId));
      const bracket = await eightTeamKnockout(world);
      await session(world, 'Hari 1', at('01:00'), at('10:00'));
      const response = await generate(world);
      expect(response.status, JSON.stringify(response.body)).toBe(201);
      const assignments = response.body.data.assignments as RunAssignment[];
      expect(response.body.data.metrics).toMatchObject({ status: 'COMPLETE', participantCoverage: 'PARTIAL' });
      for (const semi of bracket.semiFinals) {
        // Each semi-final waits for (at least) the two quarter-finals that feed it, plus rest.
        const rested = bracket.quarterFinals.filter((quarter) => span(assignmentOf(assignments, semi)).start - span(assignmentOf(assignments, quarter)).end >= 15 * 60_000);
        expect(rested.length).toBeGreaterThanOrEqual(2);
        expect(span(assignmentOf(assignments, bracket.final)).start - span(assignmentOf(assignments, semi)).end).toBeGreaterThanOrEqual(15 * 60_000);
      }
    });

    it('keeps locked and in-progress bookings exactly, plans around them, and can keep every existing booking', async () => {
      const world = await schedulingWorld();
      const fixture = await multiCategory(world);
      await session(world, 'Pagi', at('01:00'), at('05:00'));
      await world.schedule(fixture.singles, { courtId: world.court.one, scheduledAt: at('01:00') }).expect(200);
      await request(app).post(`/api/v1/scorer/matches/${fixture.singles}/start`).set(world.headers).send({ expectedRevision: 1 }).expect(200);
      await world.schedule(fixture.tie.id, { courtId: world.court.two, scheduledAt: at('03:00') }).expect(200);
      await request(app).post(`/api/v1/admin/matches/${fixture.tie.id}/schedule-lock`).set(world.headers).send({}).expect(200);
      // A legacy booking that breaks A1's rest after the tie (written before the rules applied).
      await connection.db.update(matches).set({ courtId: world.court.one, scheduledAt: at('04:30') }).where(eq(matches.id, fixture.rosterSingles));

      const replanned = (await generate(world)).body.data;
      const assignments = replanned.assignments as RunAssignment[];
      expect(assignmentOf(assignments, fixture.singles)).toMatchObject({ courtId: world.court.one, scheduledAt: at('01:00'), locked: true });
      expect(assignmentOf(assignments, fixture.tie.id)).toMatchObject({ courtId: world.court.two, scheduledAt: at('03:00'), plannedDurationMinutes: 90, locked: true });
      // Budi is mid-match until 01:30 and rests 20 minutes: his doubles cannot start before 01:50.
      expect(span(assignmentOf(assignments, fixture.doubles)).start).toBeGreaterThanOrEqual(Date.parse(at('01:50')));
      // The roster member's singles is replanned away from the tie (03:00–04:30, plus rest).
      const rosterSpan = span(assignmentOf(assignments, fixture.rosterSingles));
      expect(rosterSpan.end + 20 * 60_000 <= Date.parse(at('03:00')) || rosterSpan.start >= Date.parse(at('04:50'))).toBe(true);
      expect(replanned.metrics.valid).toBe(true);

      const kept = (await generate(world, { keepExistingBookings: true })).body.data;
      // Kept as it is: the existing rest conflict is reported as a baseline finding, never silently fixed.
      expect(assignmentOf(kept.assignments, fixture.rosterSingles)).toMatchObject({ courtId: world.court.one, scheduledAt: at('04:30'), locked: false });
      expect(kept.violations.some((entry: { severity: string; code: string }) => entry.severity === 'BASELINE' && entry.code === 'PARTICIPANT_REST')).toBe(true);
      expect(kept.metrics.valid).toBe(true);
    });

    it('explains fixtures it cannot place, in Indonesian, and says which reasons are proven', async () => {
      const world = await schedulingWorld();
      const fixture = await multiCategory(world);
      // 60 minutes is shorter than the 90-minute tie.
      await session(world, 'Singkat', at('01:00'), at('02:00'));
      const run = (await generate(world)).body.data;
      expect(run.metrics.status).toBe('PARTIAL');
      expect(assignmentOf(run.assignments, fixture.tie.id)).toMatchObject({ courtId: null, scheduledAt: null, plannedDurationMinutes: null });
      const tie = (run.metrics.unscheduled as Array<{ matchId: string; reasons: Array<{ code: string; certainty: string; message: string }> }>).find((entry) => entry.matchId === fixture.tie.id)!;
      expect(tie.reasons).toEqual([{ code: 'DURATION_EXCEEDS_WINDOWS', certainty: 'PROVEN', message: expect.stringContaining('lebih panjang dari setiap sesi') }]);
    });

    it('refuses to store a plan when the schedule changed while it was being made', async () => {
      const world = await schedulingWorld();
      const fixture = await multiCategory(world);
      await session(world, 'Pagi', at('01:00'), at('05:00'));
      const actor: Principal = { id: world.owner.id, email: world.owner.email };
      const racing = createSchedulingService(createApplicationContext(config, connection.db, connection), {
        afterSolve: async () => {
          await world.schedule(fixture.singles, { courtId: world.court.one, scheduledAt: at('04:00') }).expect(200);
        },
      });
      await expect(racing.generateRun(world.tournamentId, { startAt: at('00:00') }, actor)).rejects.toMatchObject({ code: 'STALE_REVISION' });
      expect(await connection.db.select().from(scheduleRuns).where(eq(scheduleRuns.tournamentId, world.tournamentId))).toEqual([]);
      // A match cancelled meanwhile does not move the revision but still changes the inputs.
      const scoring = createSchedulingService(createApplicationContext(config, connection.db, connection), {
        afterSolve: async () => {
          await connection.db.update(matches).set({ status: 'CANCELLED' }).where(eq(matches.id, fixture.doubles));
        },
      });
      await expect(scoring.generateRun(world.tournamentId, { startAt: at('00:00') }, actor)).rejects.toMatchObject({ code: 'STALE_REVISION' });
      // An explicit expected revision is checked up front too.
      const stale = await generate(world, { expectedScheduleRevision: (await revisionOf(world.tournamentId)) + 1 });
      expect(stale.status).toBe(409);
      expect(stale.body.error.code).toBe('STALE_REVISION');
    });

    it('fences generation by tenant and refuses inputs it cannot plan with', async () => {
      const world = await schedulingWorld();
      await multiCategory(world);
      const outsider = await seedMember('ADMIN', `s3-outsider-${randomUUID()}@example.test`);
      const outsiderAuth = bearer((await login(outsider.email, outsider.password)).token);
      expect((await request(app).post(`/api/v1/admin/tournaments/${world.tournamentId}/schedule-runs`).set(outsiderAuth).send({ startAt: at('00:00'), endAt: at('10:00') })).status).toBe(403);

      // No sessions and no end: the solver never invents working hours.
      const noHours = await generate(world);
      expect(noHours.status).toBe(400);
      expect(noHours.body.error).toMatchObject({ code: 'VALIDATION_FAILED', message: expect.stringContaining('belum punya sesi') });
      // With an explicit end it plans in [startAt, endAt).
      expect((await generate(world, { endAt: at('06:00') })).status).toBe(201);

      const other = await schedulingWorld();
      const foreign = await other.category('XX', 'SINGLES');
      expect((await generate(world, { endAt: at('06:00'), categoryIds: [foreign.categoryId] })).status).toBe(404);
      expect((await generate(world, { endAt: at('06:00'), courtIds: [other.court.one] })).status).toBe(404);
      expect((await generate(world, { endAt: at('06:00'), maxIterations: 999_999 })).status).toBe(400);
      expect((await generate(world, { startAt: at('06:00'), endAt: at('05:00') })).status).toBe(400);
    });

    it('plans a relay match as one fixture of one match length', async () => {
      const f = await relayFixture();
      const [relay] = await fixtures(f);
      await f.send(`tournaments/${f.tournamentId}/courts`, { name: 'Lapangan Estafet' });
      await f.send(`tournaments/${f.tournamentId}/sessions`, { label: 'Pagi', startsAt: at('01:00'), endsAt: at('05:00') });
      const settings = (await request(app).get(`/api/v1/admin/tournaments/${f.tournamentId}/scheduling`).set(f.auth)).body.data;
      const run = (await generate({ tournamentId: f.tournamentId, headers: f.auth })).body.data;
      expect(run.metrics.status).toBe('COMPLETE');
      expect(assignmentOf(run.assignments, relay!.id)).toMatchObject({ plannedDurationMinutes: settings.categories[0].effectiveMatchDurationMinutes, scheduledAt: at('01:00') });
    });

    describe('Phase S4: preview, validate, apply and discard', () => {
      type Fixture = Awaited<ReturnType<typeof multiCategory>>;
      const runPath = (runId: string, action = '') => `/api/v1/admin/schedule-runs/${runId}${action}`;
      const actorOf = (world: World): Principal => ({ id: world.owner.id, email: world.owner.email });
      const applyHttp = async (world: { tournamentId: string; headers: Record<string, string> }, runId: string, extra: Record<string, unknown> = {}) =>
        request(app).post(runPath(runId, '/apply')).set(world.headers).send({ expectedScheduleRevision: await revisionOf(world.tournamentId), ...extra });
      const bookingOf = async (world: World, matchId: string) => {
        const row = await world.rowOf(matchId);
        return { courtId: row.courtId, scheduledAt: row.scheduledAt === null ? null : new Date(row.scheduledAt).toISOString(), plannedDurationMinutes: row.plannedDurationMinutes };
      };
      const bookingsOf = async (world: World, ids: readonly string[]) => Promise.all(ids.map((id) => bookingOf(world, id)));
      const applyAudits = async (runId: string) => connection.db.select().from(auditLog).where(and(eq(auditLog.entityId, runId), eq(auditLog.action, 'APPLY_SCHEDULE_RUN')));
      const runStatus = async (runId: string) => (await connection.db.select({ status: scheduleRuns.status }).from(scheduleRuns).where(eq(scheduleRuns.id, runId)))[0]!.status;
      /** The whole live schedule, checked by the validator: no double booking, no rest breach. */
      const liveScheduleValid = async (tournamentId: string) => {
        const schedule = await connection.db.transaction((transaction) => loadTournamentSchedule(transaction, tournamentId));
        return validateSchedule({ items: schedule.baseline, resources: schedule.resources, dependencies: schedule.dependencies, constraints: schedule.constraints });
      };
      async function plannedWorld() {
        // Each world logs a new organiser in; a fresh app keeps the login rate limit (5) out of the way.
        app = createApp(createApplicationContext(config, connection.db, connection));
        const world = await schedulingWorld();
        const fixture = await multiCategory(world);
        await session(world, 'Pagi', at('01:00'), at('05:00'));
        return { world, fixture };
      }
      async function generated(world: World, body: Record<string, unknown> = {}) {
        const response = await generate(world, body);
        expect(response.status, JSON.stringify(response.body)).toBe(201);
        return response.body.data as { id: string; assignments: RunAssignment[]; metrics: { status: string } };
      }
      /** A hand-made run (Phase S2 service) laid out over the four fixtures; `doubles` may be overridden. */
      async function handMade(world: World, fixture: Fixture, doubles: { courtId: string; scheduledAt: string }) {
        const service = createSchedulingService(createApplicationContext(config, connection.db, connection));
        return service.createRun(world.tournamentId, {
          solver: 'hand@1', seed: null, parameters: {}, metrics: {}, violations: [],
          assignments: [
            { matchId: fixture.singles, courtId: world.court.one, scheduledAt: at('01:00'), plannedDurationMinutes: 30 },
            { matchId: fixture.doubles, ...doubles, plannedDurationMinutes: 30 },
            { matchId: fixture.tie.id, courtId: world.court.two, scheduledAt: at('02:30'), plannedDurationMinutes: 90 },
            { matchId: fixture.rosterSingles, courtId: world.court.two, scheduledAt: at('04:30'), plannedDurationMinutes: 30 },
          ],
        }, actorOf(world));
      }

      it('previews a draft fixture by fixture, then applies it atomically: one revision, one audit row, events only after commit', async () => {
        const { world, fixture } = await plannedWorld();
        await connection.db.update(tournaments).set({ publishedAt: new Date().toISOString(), slug: `s4-${world.tournamentId}` }).where(eq(tournaments.id, world.tournamentId));
        // Today: singles booked late on court 2; the roster member's singles booked and locked early.
        await world.schedule(fixture.singles, { courtId: world.court.two, scheduledAt: at('04:30') }).expect(200);
        await world.schedule(fixture.rosterSingles, { courtId: world.court.one, scheduledAt: at('01:00') }).expect(200);
        await request(app).post(`/api/v1/admin/matches/${fixture.rosterSingles}/schedule-lock`).set(world.headers).send({}).expect(200);
        const run = await generated(world);
        const before = await bookingsOf(world, fixture.open);

        const preview = await request(app).get(runPath(run.id, '/preview')).set(world.headers);
        expect(preview.status, JSON.stringify(preview.body)).toBe(200);
        expect(scheduleRunPreviewSchema.safeParse(preview.body.data).success).toBe(true);
        const byMatch = new Map((preview.body.data.fixtures as Array<{ matchId: string; classification: string; explanation: string; current: unknown; proposed: unknown }>).map((entry) => [entry.matchId, entry]));
        expect(byMatch.get(fixture.rosterSingles)).toMatchObject({ classification: 'PRESERVED_LOCKED', explanation: expect.stringContaining('dipertahankan') });
        expect(byMatch.get(fixture.singles)).toMatchObject({ classification: 'RESCHEDULED', explanation: expect.stringContaining('Dipindah dari Lapangan 2') });
        expect(byMatch.get(fixture.doubles)).toMatchObject({ classification: 'NEWLY_SCHEDULED', current: null });
        expect(byMatch.get(fixture.tie.id)).toMatchObject({ classification: 'NEWLY_SCHEDULED', proposed: expect.objectContaining({ plannedDurationMinutes: 90 }) });
        expect(preview.body.data.counts).toMatchObject({ NEWLY_SCHEDULED: 2, RESCHEDULED: 1, PRESERVED_LOCKED: 1, UNSCHEDULED: 0, CONFLICTED: 0 });
        expect(preview.body.data.validation).toMatchObject({ eligible: true, stale: false, blockers: [], summary: expect.stringContaining('bisa diterapkan') });
        const validated = await request(app).post(runPath(run.id, '/validate')).set(world.headers).send({});
        expect(validated.status).toBe(200);
        expect(scheduleRunValidationSchema.parse(validated.body.data)).toMatchObject({ eligible: true, needsConfirmation: false });
        // Reviewing changes nothing, and the public schedule shows only real bookings.
        expect(await bookingsOf(world, fixture.open)).toEqual(before);
        const publicBefore = await request(app).get(`/api/v1/public/tournaments/s4-${world.tournamentId}/schedule`);
        expect(publicBefore.body.data.find((entry: { id: string }) => entry.id === fixture.singles)).toMatchObject({ courtId: world.court.two, scheduledAt: at('04:30') });

        // Apply with a publisher that records what is committed when each event fires.
        const seen: Array<{ kind: string; id: string; committed: string }> = [];
        const recorder = {
          tournamentChanged: async (id: string) => { seen.push({ kind: 'tournament', id, committed: await runStatus(run.id) }); },
          categoryChanged: async (id: string) => { seen.push({ kind: 'category', id, committed: await runStatus(run.id) }); },
          matchChanged: async (id: string) => { seen.push({ kind: 'match', id, committed: await runStatus(run.id) }); },
        };
        const service = createSchedulingService(createApplicationContext(config, connection.db, connection, recorder));
        const revision = await revisionOf(world.tournamentId);
        const applied = await service.applyRun(run.id, { expectedScheduleRevision: revision }, actorOf(world));
        expect(scheduleRunApplyResultSchema.parse(applied)).toMatchObject({ previousScheduleRevision: revision, scheduleRevision: revision + 1, run: { status: 'APPLIED', appliedBy: world.owner.id } });
        expect([...applied.changedMatchIds].sort()).toEqual([fixture.singles, fixture.doubles, fixture.tie.id].sort());
        expect(await revisionOf(world.tournamentId)).toBe(revision + 1);
        for (const assignment of run.assignments) {
          expect(await bookingOf(world, assignment.matchId)).toEqual({ courtId: assignment.courtId, scheduledAt: assignment.scheduledAt, plannedDurationMinutes: assignment.plannedDurationMinutes });
        }
        const tieBooking = assignmentOf(run.assignments, fixture.tie.id);
        for (const rubberId of fixture.tie.rubberIds) expect(await world.rowOf(rubberId)).toMatchObject({ courtId: tieBooking.courtId });
        expect(await bookingOf(world, fixture.rosterSingles)).toEqual(before[fixture.open.indexOf(fixture.rosterSingles)]);
        const audits = await applyAudits(run.id);
        expect(audits).toHaveLength(1);
        expect(audits[0]!).toMatchObject({ actorId: world.owner.id, actorRole: 'OWNER', tournamentId: world.tournamentId });
        expect(audits[0]!.afterState).toMatchObject({ status: 'APPLIED', previousScheduleRevision: revision, scheduleRevision: revision + 1, changedCount: 3, solver: 'greedy-local-search@1.1.0', seed: 1 });
        // Events: after commit (the run already reads APPLIED), one per tournament and category, then per match.
        expect(seen.length).toBeGreaterThan(0);
        expect(seen.every((event) => event.committed === 'APPLIED')).toBe(true);
        expect(seen.filter((event) => event.kind === 'tournament')).toHaveLength(1);
        expect(seen.filter((event) => event.kind === 'match').map((event) => event.id)).toEqual(expect.arrayContaining([fixture.singles, fixture.doubles, fixture.tie.id, ...fixture.tie.rubberIds]));
        const publicAfter = await request(app).get(`/api/v1/public/tournaments/s4-${world.tournamentId}/schedule`);
        expect(publicAfter.body.data.find((entry: { id: string }) => entry.id === fixture.singles)).toMatchObject({ courtId: assignmentOf(run.assignments, fixture.singles).courtId });
        expect((await liveScheduleValid(world.tournamentId)).valid).toBe(true);

        // Retrying changes nothing: no second revision, audit row or event.
        const events = seen.length;
        await expect(service.applyRun(run.id, { expectedScheduleRevision: revision + 1 }, actorOf(world))).rejects.toMatchObject({ code: 'SCHEDULE_RUN_APPLIED' });
        const retried = await applyHttp(world, run.id);
        expect(retried.status).toBe(409);
        expect(retried.body.error.code).toBe('SCHEDULE_RUN_APPLIED');
        expect(await revisionOf(world.tournamentId)).toBe(revision + 1);
        expect(await applyAudits(run.id)).toHaveLength(1);
        expect(seen).toHaveLength(events);
        // Applied runs stay readable, and cannot be discarded.
        expect((await request(app).get(runPath(run.id)).set(world.headers)).body.data.status).toBe('APPLIED');
        expect((await request(app).get(runPath(run.id, '/preview')).set(world.headers)).body.data.validation.blockers[0].reason).toBe('RUN_APPLIED');
        expect((await request(app).post(runPath(run.id, '/discard')).set(world.headers).send({})).body.error.code).toBe('SCHEDULE_RUN_APPLIED');
      });

      it('refuses a partial run, explains it, and lets it be discarded exactly once', async () => {
        const world = await schedulingWorld();
        const fixture = await multiCategory(world);
        await session(world, 'Singkat', at('01:00'), at('02:00'));
        const run = await generated(world);
        expect(run.metrics.status).toBe('PARTIAL');
        const preview = (await request(app).get(runPath(run.id, '/preview')).set(world.headers)).body.data;
        expect(preview.fixtures.find((entry: { matchId: string }) => entry.matchId === fixture.tie.id)).toMatchObject({ classification: 'UNSCHEDULED', explanation: expect.stringContaining('lebih panjang dari setiap sesi') });
        // The tie is longer than the session; Budi's doubles cannot fit after his rest either.
        expect(preview.validation).toMatchObject({ eligible: false, blockers: [expect.objectContaining({ reason: 'PARTIAL', code: 'SCHEDULE_RUN_PARTIAL', matchIds: expect.arrayContaining([fixture.tie.id]) })] });
        const revision = await revisionOf(world.tournamentId);
        const refused = await applyHttp(world, run.id);
        expect(refused.status).toBe(409);
        expect(refused.body.error.code).toBe('SCHEDULE_RUN_PARTIAL');
        for (const id of fixture.open) expect(await bookingOf(world, id)).toMatchObject({ courtId: null, scheduledAt: null });
        expect(await revisionOf(world.tournamentId)).toBe(revision);

        const discarded = await request(app).post(runPath(run.id, '/discard')).set(world.headers).send();
        expect(discarded.status, JSON.stringify(discarded.body)).toBe(200);
        expect(discarded.body.data.status).toBe('DISCARDED');
        expect((await applyHttp(world, run.id)).body.error.code).toBe('SCHEDULE_RUN_DISCARDED');
        expect((await request(app).post(runPath(run.id, '/discard')).set(world.headers).send({})).body.error.code).toBe('SCHEDULE_RUN_DISCARDED');
        expect(await revisionOf(world.tournamentId)).toBe(revision);
      });

      it('re-validates every proposed booking against the live constraints, whatever the run claims', async () => {
        const world = await schedulingWorld();
        const fixture = await multiCategory(world);
        const cases: Array<[string, { courtId: string; scheduledAt: string }, string, string]> = [
          ['court overlap with the tie', { courtId: world.court.two, scheduledAt: at('03:00') }, 'COURT_OCCUPIED', 'RESOURCE_OVERLAP'],
          ['Budi on two courts at once', { courtId: world.court.two, scheduledAt: at('01:10') }, 'TEAM_ALREADY_PLAYING', 'PARTICIPANT_OVERLAP'],
          ['Budi without his 20 minutes of rest', { courtId: world.court.two, scheduledAt: at('01:40') }, 'SCHEDULE_CONFLICT', 'PARTICIPANT_REST'],
        ];
        for (const [label, doubles, apiCode, finding] of cases) {
          const run = await handMade(world, fixture, doubles);
          const validation = (await request(app).post(runPath(run.id, '/validate')).set(world.headers).send({})).body.data;
          expect(validation.eligible, label).toBe(false);
          expect(validation.conflicts.map((entry: { code: string }) => entry.code), label).toContain(finding);
          const preview = (await request(app).get(runPath(run.id, '/preview')).set(world.headers)).body.data;
          expect(preview.fixtures.find((entry: { matchId: string }) => entry.matchId === fixture.doubles).classification, label).toBe('CONFLICTED');
          const refused = await applyHttp(world, run.id);
          expect(refused.status, label).toBe(409);
          expect(refused.body.error.code, label).toBe(apiCode);
          expect(refused.body.error.details.blockers[0].reason, label).toBe('HARD_CONFLICT');
          expect(await runStatus(run.id)).toBe('DRAFT');
          for (const id of fixture.open) expect(await bookingOf(world, id), label).toMatchObject({ courtId: null, scheduledAt: null });
        }
        // The same layout without the clash applies.
        const good = await handMade(world, fixture, { courtId: world.court.one, scheduledAt: at('02:00') });
        expect((await request(app).post(runPath(good.id, '/validate')).set(world.headers).send({})).body.data.eligible).toBe(true);
        expect((await applyHttp(world, good.id)).status).toBe(200);
        expect(await bookingOf(world, fixture.doubles)).toEqual({ courtId: world.court.one, scheduledAt: at('02:00'), plannedDurationMinutes: 30 });
      });

      it('re-checks knockout order, and refuses a draft once advancement changes who plays', async () => {
        const world = await schedulingWorld();
        const bracket = await eightTeamKnockout(world);
        await session(world, 'Hari 1', at('01:00'), at('10:00'));
        const service = createSchedulingService(createApplicationContext(config, connection.db, connection));
        const slot = (index: number) => ({ courtId: index % 2 === 0 ? world.court.one : world.court.two, plannedDurationMinutes: 30 });
        const outOfOrder = await service.createRun(world.tournamentId, {
          solver: 'hand@1', seed: null, parameters: {}, metrics: {}, violations: [],
          assignments: [
            ...bracket.quarterFinals.map((matchId, index) => ({ matchId, ...slot(index), scheduledAt: at(index < 2 ? '01:00' : '01:30') })),
            ...bracket.semiFinals.map((matchId, index) => ({ matchId, ...slot(index), scheduledAt: at('03:00') })),
            { matchId: bracket.final, courtId: world.court.one, scheduledAt: at('02:00'), plannedDurationMinutes: 30 },
          ],
        }, actorOf(world));
        const refused = await applyHttp(world, outOfOrder.id);
        expect(refused.body.error.code).toBe('SCHEDULE_CONFLICT');
        expect(refused.body.error.details.conflicts.map((entry: { code: string }) => entry.code)).toContain('DEPENDENCY_ORDER');

        const run = await generated(world);
        expect((await request(app).post(runPath(run.id, '/validate')).set(world.headers).send({})).body.data).toMatchObject({ eligible: true, participantCoverage: 'PARTIAL' });
        // Advancement fills a semi-final without moving the schedule revision.
        const quarter = await world.rowOf(bracket.quarterFinals[0]!);
        const revision = await revisionOf(world.tournamentId);
        await connection.db.update(matches).set({ homeTeamId: quarter.homeTeamId }).where(eq(matches.id, bracket.semiFinals[0]!));
        expect(await revisionOf(world.tournamentId)).toBe(revision);
        const validation = (await request(app).post(runPath(run.id, '/validate')).set(world.headers).send({})).body.data;
        expect(validation).toMatchObject({ eligible: false, stale: true, blockers: [expect.objectContaining({ reason: 'INPUT_CHANGED', code: 'SCHEDULE_RUN_STALE' })] });
        const stale = await applyHttp(world, run.id);
        expect(stale.status).toBe(409);
        expect(stale.body.error).toMatchObject({ code: 'SCHEDULE_RUN_STALE', message: expect.stringContaining('Buat ulang') });
        for (const id of [...bracket.quarterFinals, ...bracket.semiFinals, bracket.final]) expect(await bookingOf(world, id)).toMatchObject({ courtId: null });
      });

      it('keeps unknown knockout winners provisional: possible clashes need an explicit acknowledgement', async () => {
        const world = await schedulingWorld();
        const bracket = await eightTeamKnockout(world);
        // A quarter-finalist also plays singles in another event, at the time of the final.
        const quarter = await world.rowOf(bracket.quarterFinals[0]!);
        const dual = await world.player('Dua Nomor');
        await connection.db.insert(teamMembers).values({ id: randomUUID(), teamId: quarter.homeTeamId!, categoryId: quarter.categoryId, playerId: dual, position: 1 });
        const other = await world.category('XS', 'SINGLES');
        const otherMatch = await world.fixture(other, await world.team(other, 'Dua Nomor', [dual]), await world.team(other, 'Lawan', [await world.player('Lawan')]));
        const service = createSchedulingService(createApplicationContext(config, connection.db, connection));
        const run = await service.createRun(world.tournamentId, {
          solver: 'hand@1', seed: null, parameters: {}, metrics: {}, violations: [],
          assignments: [
            ...bracket.quarterFinals.map((matchId, index) => ({ matchId, courtId: index % 2 === 0 ? world.court.one : world.court.two, scheduledAt: at(index < 2 ? '01:00' : '01:30'), plannedDurationMinutes: 30 })),
            ...bracket.semiFinals.map((matchId, index) => ({ matchId, courtId: index === 0 ? world.court.one : world.court.two, scheduledAt: at('02:00'), plannedDurationMinutes: 30 })),
            { matchId: bracket.final, courtId: world.court.one, scheduledAt: at('03:00'), plannedDurationMinutes: 30 },
            { matchId: otherMatch, courtId: world.court.two, scheduledAt: at('03:00'), plannedDurationMinutes: 30 },
          ],
        }, actorOf(world));
        const validation = (await request(app).post(runPath(run.id, '/validate')).set(world.headers).send({})).body.data;
        expect(validation).toMatchObject({ eligible: true, needsConfirmation: true, participantCoverage: 'PARTIAL' });
        expect(validation.unresolvedMatchIds).toEqual(expect.arrayContaining([bracket.final, ...bracket.semiFinals]));
        expect(validation.warnings.map((warning: { code: string }) => warning.code)).toContain('POTENTIAL_PARTICIPANT_CONFLICT');
        const unconfirmed = await applyHttp(world, run.id);
        expect(unconfirmed.status).toBe(409);
        expect(unconfirmed.body.error.code).toBe('SCHEDULE_RUN_NEEDS_CONFIRMATION');
        expect(await bookingOf(world, bracket.final)).toMatchObject({ courtId: null });
        const confirmed = await applyHttp(world, run.id, { acknowledgeWarnings: true });
        expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
        // Applied, but still not claimed safe: the advisories and partial coverage come back with it.
        expect(confirmed.body.data).toMatchObject({ participantCoverage: 'PARTIAL', warnings: expect.arrayContaining([expect.objectContaining({ code: 'POTENTIAL_PARTICIPANT_CONFLICT' })]) });
        expect(await bookingOf(world, bracket.final)).toEqual({ courtId: world.court.one, scheduledAt: at('03:00'), plannedDurationMinutes: 30 });
      });

      it('refuses drafts made stale by closures, sessions, durations, locks, started or completed matches', async () => {
        type Mutation = (world: World, fixture: Fixture) => Promise<void>;
        const mutations: Array<[string, Mutation, string, string]> = [
          ['court closure', async (world) => { await request(app).post(`/api/v1/admin/courts/${world.court.one}/unavailability`).set(world.headers).send({ startsAt: at('01:00'), endsAt: at('02:00'), reason: 'Lantai basah' }).expect(201); }, 'SCHEDULE_RUN_STALE', 'REVISION_MOVED'],
          ['changed session', async (world) => {
            const sessions = (await request(app).get(`/api/v1/admin/tournaments/${world.tournamentId}/scheduling`).set(world.headers)).body.data.sessions as Array<{ id: string }>;
            await request(app).patch(`/api/v1/admin/sessions/${sessions[0]!.id}`).set(world.headers).send({ endsAt: at('06:00') }).expect(200);
          }, 'SCHEDULE_RUN_STALE', 'REVISION_MOVED'],
          ['changed duration (written without a revision)', async (world, fixture) => {
            const categoryId = (await world.rowOf(fixture.doubles)).categoryId;
            await connection.db.update(tournamentCategories).set({ matchDurationMinutes: 45 }).where(eq(tournamentCategories.id, categoryId));
          }, 'SCHEDULE_RUN_STALE', 'INPUT_CHANGED'],
          ['changed lock', async (world, fixture) => { await request(app).post(`/api/v1/admin/matches/${fixture.singles}/schedule-lock`).set(world.headers).send({}).expect(200); }, 'SCHEDULE_RUN_STALE', 'REVISION_MOVED'],
          ['started match', async (world, fixture) => { await request(app).post(`/api/v1/scorer/matches/${fixture.singles}/start`).set(world.headers).send({ expectedRevision: 1 }).expect(200); }, 'SCHEDULE_RUN_STALE', 'INPUT_CHANGED'],
          ['completed match', async (world, fixture) => {
            const row = await world.rowOf(fixture.doubles);
            await connection.db.update(matches).set({ status: 'COMPLETED', resultType: 'NORMAL', winnerTeamId: row.homeTeamId }).where(eq(matches.id, fixture.doubles));
          }, 'SCHEDULE_RUN_STALE', 'INPUT_CHANGED'],
        ];
        for (const [label, mutate, code, reason] of mutations) {
          const { world, fixture } = await plannedWorld();
          // Singles is booked today, so the lock and start cases have a booking to act on.
          await world.schedule(fixture.singles, { courtId: world.court.two, scheduledAt: at('04:30') }).expect(200);
          const run = await generated(world);
          await mutate(world, fixture);
          const before = await bookingsOf(world, fixture.open);
          const revision = await revisionOf(world.tournamentId);
          const preview = (await request(app).get(runPath(run.id, '/preview')).set(world.headers)).body.data;
          expect(preview.validation, label).toMatchObject({ eligible: false, stale: true });
          const refused = await applyHttp(world, run.id);
          expect(refused.status, label).toBe(409);
          expect(refused.body.error.code, label).toBe(code);
          expect(refused.body.error.details.blockers[0].reason, label).toBe(reason);
          expect(await bookingsOf(world, fixture.open), label).toEqual(before);
          expect(await revisionOf(world.tournamentId), label).toBe(revision);
          expect(await runStatus(run.id), label).toBe('DRAFT');
        }
        // An out-of-date expected revision is refused before anything is evaluated.
        const { world } = await plannedWorld();
        const run = await generated(world);
        const old = await revisionOf(world.tournamentId);
        await request(app).post(`/api/v1/admin/courts/${world.court.two}/unavailability`).set(world.headers).send({ startsAt: at('04:00'), endsAt: at('05:00'), reason: 'Perbaikan' }).expect(201);
        const stale = await request(app).post(runPath(run.id, '/apply')).set(world.headers).send({ expectedScheduleRevision: old });
        expect(stale.body.error.code).toBe('STALE_REVISION');
        // The body is required: an apply without an expected revision is a validation error.
        expect((await request(app).post(runPath(run.id, '/apply')).set(world.headers).send({})).status).toBe(400);
      });

      it('applies a relay draft, and rolls back every write when the apply fails before commit', async () => {
        const f = await relayFixture();
        const [relay] = await fixtures(f);
        await f.send(`tournaments/${f.tournamentId}/courts`, { name: 'Lapangan Estafet' });
        await f.send(`tournaments/${f.tournamentId}/sessions`, { label: 'Pagi', startsAt: at('01:00'), endsAt: at('05:00') });
        const relayWorld = { tournamentId: f.tournamentId, headers: f.auth };
        const run = (await generate(relayWorld)).body.data as { id: string; assignments: RunAssignment[] };
        const actor: Principal = { id: f.owner.id, email: f.owner.email };
        const events: string[] = [];
        const recorder = { tournamentChanged: async (id: string) => { events.push(id); }, categoryChanged: async (id: string) => { events.push(id); }, matchChanged: async (id: string) => { events.push(id); } };
        const failing = createSchedulingService(createApplicationContext(config, connection.db, connection, recorder), { beforeApplyCommit: async () => { throw new Error('crash before commit'); } });
        const revision = await revisionOf(f.tournamentId);
        await expect(failing.applyRun(run.id, { expectedScheduleRevision: revision }, actor)).rejects.toThrow('crash before commit');
        expect(await details(f.auth, relay!.id)).toMatchObject({ courtId: null, scheduledAt: null });
        expect(await revisionOf(f.tournamentId)).toBe(revision);
        expect(await runStatus(run.id)).toBe('DRAFT');
        expect(await applyAudits(run.id)).toEqual([]);
        expect(events).toEqual([]);

        const applied = await applyHttp(relayWorld, run.id);
        expect(applied.status, JSON.stringify(applied.body)).toBe(200);
        const booked = assignmentOf(run.assignments, relay!.id);
        expect(await details(f.auth, relay!.id)).toMatchObject({ courtId: booked.courtId, scheduledAt: booked.scheduledAt });
      });

      it('serialises concurrent applies, discards and manual bookings on a real database', async () => {
        // Two admins apply the same run: exactly one wins, once.
        {
          const { world } = await plannedWorld();
          const run = await generated(world);
          const revision = await revisionOf(world.tournamentId);
          const responses = await Promise.all([applyHttp(world, run.id), applyHttp(world, run.id)]);
          expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
          expect(responses.find((response) => response.status === 409)!.body.error.code).toBe('SCHEDULE_RUN_APPLIED');
          expect(await revisionOf(world.tournamentId)).toBe(revision + 1);
          expect(await applyAudits(run.id)).toHaveLength(1);
        }
        // Two admins apply different runs planned from the same state: the second is stale.
        {
          const { world } = await plannedWorld();
          const first = await generated(world);
          const second = await generated(world, { seed: 7, weights: { makespan: 0, participantWait: 50 } });
          const revision = await revisionOf(world.tournamentId);
          const responses = await Promise.all([applyHttp(world, first.id), applyHttp(world, second.id)]);
          expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
          expect(['STALE_REVISION', 'SCHEDULE_RUN_STALE']).toContain(responses.find((response) => response.status === 409)!.body.error.code);
          expect(await revisionOf(world.tournamentId)).toBe(revision + 1);
          expect((await liveScheduleValid(world.tournamentId)).valid).toBe(true);
        }
        // Apply against a manual booking of one of its fixtures: serialised, never double-booked.
        {
          const { world, fixture } = await plannedWorld();
          const run = await generated(world);
          const revision = await revisionOf(world.tournamentId);
          const target = assignmentOf(run.assignments, fixture.tie.id);
          const responses = await Promise.all([
            applyHttp(world, run.id),
            world.schedule(fixture.singles, { courtId: target.courtId, scheduledAt: target.scheduledAt }),
          ]);
          const succeeded = responses.filter((response) => response.status === 200).length;
          expect(succeeded).toBeGreaterThanOrEqual(1);
          expect(await revisionOf(world.tournamentId)).toBe(revision + succeeded);
          expect((await liveScheduleValid(world.tournamentId)).valid).toBe(true);
        }
        // Apply against discard of the same run: one decision, and the bookings match it.
        {
          const { world, fixture } = await plannedWorld();
          const run = await generated(world);
          const responses = await Promise.all([applyHttp(world, run.id), request(app).post(runPath(run.id, '/discard')).set(world.headers).send({})]);
          expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
          const status = await runStatus(run.id);
          expect(['APPLIED', 'DISCARDED']).toContain(status);
          const booked = (await bookingsOf(world, fixture.open)).filter((booking) => booking.scheduledAt !== null).length;
          expect(booked).toBe(status === 'APPLIED' ? fixture.open.length : 0);
        }
        // Deterministically: while one apply is held open before commit, another waits; it then sees the change.
        {
          const { world } = await plannedWorld();
          const first = await generated(world);
          const second = await generated(world, { seed: 7, weights: { makespan: 0, participantWait: 50 } });
          let entered!: () => void;
          let release!: () => void;
          const inside = new Promise<void>((resolve) => { entered = resolve; });
          const gate = new Promise<void>((resolve) => { release = resolve; });
          const holding = createSchedulingService(createApplicationContext(config, connection.db, connection), { beforeApplyCommit: async () => { entered(); await gate; } });
          const revision = await revisionOf(world.tournamentId);
          const held = holding.applyRun(first.id, { expectedScheduleRevision: revision }, actorOf(world));
          await inside;
          let answered = false;
          const waiting = request(app).post(runPath(second.id, '/apply')).set(world.headers).send({ expectedScheduleRevision: revision }).then((response) => { answered = true; return response; });
          await new Promise((resolve) => setTimeout(resolve, 400));
          expect(answered).toBe(false);
          release();
          await held;
          const response = await waiting;
          expect(response.status).toBe(409);
          expect(['STALE_REVISION', 'SCHEDULE_RUN_STALE']).toContain(response.body.error.code);
          expect(await revisionOf(world.tournamentId)).toBe(revision + 1);
          expect(await runStatus(second.id)).toBe('DRAFT');
        }
      });

      it('fences preview, validate, apply and discard by tenant', async () => {
        const { world } = await plannedWorld();
        const run = await generated(world);
        const outsider = await seedMember('ADMIN', `s4-outsider-${randomUUID()}@example.test`);
        const outsiderAuth = bearer((await login(outsider.email, outsider.password)).token);
        expect((await request(app).get(runPath(run.id, '/preview')).set(outsiderAuth)).status).toBe(403);
        expect((await request(app).post(runPath(run.id, '/validate')).set(outsiderAuth).send({})).status).toBe(403);
        expect((await request(app).post(runPath(run.id, '/apply')).set(outsiderAuth).send({ expectedScheduleRevision: 0 })).status).toBe(403);
        expect((await request(app).post(runPath(run.id, '/discard')).set(outsiderAuth).send({})).status).toBe(403);
        expect((await request(app).get(runPath(randomUUID(), '/preview')).set(world.headers)).status).toBe(404);
        expect(await runStatus(run.id)).toBe('DRAFT');
      });

      it('serves the planner board (Phase S5): bookings, lengths, locks, names and the newest run, read-only and fenced', async () => {
        const { world, fixture } = await plannedWorld();
        await world.schedule(fixture.tie.id, { courtId: world.court.two, scheduledAt: at('02:00') }).expect(200);
        await request(app).post(`/api/v1/admin/matches/${fixture.tie.id}/schedule-lock`).set(world.headers).send({}).expect(200);
        const run = await generated(world);
        const response = await request(app).get(`/api/v1/admin/tournaments/${world.tournamentId}/schedule-board`).set(world.headers);
        expect(response.status, JSON.stringify(response.body)).toBe(200);
        const board = scheduleBoardSchema.parse(response.body.data);
        expect(board).toMatchObject({ tournamentName: 'Jadwal Open', timezone: 'Asia/Jakarta', scheduleRevision: await revisionOf(world.tournamentId), latestRun: { id: run.id, status: 'DRAFT' } });
        // Rubbers ride on their tie: only the four fixtures appear.
        expect(board.fixtures.map((entry) => entry.matchId).sort()).toEqual([...fixture.open].sort());
        expect(board.fixtures.find((entry) => entry.matchId === fixture.tie.id)).toMatchObject({ kind: 'TIE', rubbers: 3, durationMinutes: 90, durationCaptured: true, courtId: world.court.two, scheduledAt: at('02:00'), movable: false, lockable: false, homeLabel: 'Skuad A', awayLabel: 'Skuad B' });
        expect(board.fixtures.find((entry) => entry.matchId === fixture.singles)).toMatchObject({ durationMinutes: 30, durationCaptured: false, movable: true, lockable: false, courtId: null });
        expect(board.courts.map((court) => court.name)).toEqual(['Lapangan 1', 'Lapangan 2', 'Lapangan 3']);
        const outsider = await seedMember('ADMIN', `s5-outsider-${randomUUID()}@example.test`);
        expect((await request(app).get(`/api/v1/admin/tournaments/${world.tournamentId}/schedule-board`).set(bearer((await login(outsider.email, outsider.password)).token))).status).toBe(403);
      });
    });
  });

  describe('Phase S6: live operations', () => {
    type World = Awaited<ReturnType<typeof schedulingWorld>>;
    const revisionOf = async (tournamentId: string) => (await connection.db.select({ revision: tournaments.scheduleRevision }).from(tournaments).where(eq(tournaments.id, tournamentId)))[0]!.revision;
    const minute = 60_000;
    /** Times relative to the server clock, on whole minutes: the live view runs on real time. */
    const T0 = () => Math.floor(Date.now() / minute) * minute - 20 * minute;
    const iso = (ms: number) => new Date(ms).toISOString();
    const live = (world: { tournamentId: string; headers: Record<string, string> }) => request(app).get(`/api/v1/admin/tournaments/${world.tournamentId}/live`).set(world.headers);
    const replan = (world: { tournamentId: string; headers: Record<string, string> }, body: Record<string, unknown>) => request(app).post(`/api/v1/admin/tournaments/${world.tournamentId}/live-replans`).set(world.headers).send(body);
    const applyRun = async (world: { tournamentId: string; headers: Record<string, string> }, runId: string, extra: Record<string, unknown> = {}) =>
      request(app).post(`/api/v1/admin/schedule-runs/${runId}/apply`).set(world.headers).send({ expectedScheduleRevision: await revisionOf(world.tournamentId), ...extra });
    const startMatch = async (world: World, matchId: string) => {
      const revision = (await world.rowOf(matchId)).revision;
      return request(app).post(`/api/v1/scorer/matches/${matchId}/start`).set(world.headers).send({ expectedRevision: revision });
    };

    /**
     * A court-1 match (A) published 20 minutes ago, B after it on court 1, C sharing A's
     * player on court 2, and D unrelated, later on court 2. Rest 10, buffer 5.
     */
    async function liveWorld() {
      app = createApp(createApplicationContext(config, connection.db, connection));
      const world = await schedulingWorld();
      await connection.db.update(tournaments).set({ minRestMinutes: 10, scheduleBufferMinutes: 5 }).where(eq(tournaments.id, world.tournamentId));
      const base = T0();
      await request(app).post(`/api/v1/admin/tournaments/${world.tournamentId}/sessions`).set(world.headers).send({ label: 'Hari ini', startsAt: iso(base - 60 * minute), endsAt: iso(base + 6 * 60 * minute) }).expect(201);
      const ms = await world.category('MS', 'SINGLES');
      const p = async (name: string) => world.player(name);
      const shared = await p('Andi');
      const team = async (name: string, playerId: string) => world.team(ms, name, [playerId]);
      const A = await world.fixture(ms, await team('Andi', shared), await team('Budi', await p('Budi')));
      const B = await world.fixture(ms, await team('Citra', await p('Citra')), await team('Dewi', await p('Dewi')));
      // Andi also plays doubles: player safety across categories.
      const md = await world.category('MD', 'DOUBLES');
      const C = await world.fixture(md, await world.team(md, 'Andi/Hana', [shared, await p('Hana')]), await world.team(md, 'Eko/Ika', [await p('Eko'), await p('Ika')]));
      const D = await world.fixture(ms, await team('Fajar', await p('Fajar')), await team('Gita', await p('Gita')));
      await world.schedule(A, { courtId: world.court.one, scheduledAt: iso(base) }).expect(200);
      await world.schedule(B, { courtId: world.court.one, scheduledAt: iso(base + 35 * minute) }).expect(200);
      await world.schedule(C, { courtId: world.court.two, scheduledAt: iso(base + 45 * minute) }).expect(200);
      await world.schedule(D, { courtId: world.court.two, scheduledAt: iso(base + 100 * minute) }).expect(200);
      return { world, base, A, B, C, D };
    }

    it('reports live state and impact: a late start, the court and player it holds up, and nothing invented', async () => {
      const { world, base, A, B, C, D } = await liveWorld();
      // Before anything starts: A has simply not started yet, 20 minutes late.
      const before = await live(world);
      expect(before.status, JSON.stringify(before.body)).toBe(200);
      const status = liveStatusSchema.parse(before.body.data);
      expect(status.findings.find((finding) => finding.code === 'START_MISSED')).toMatchObject({ severity: 'CONFIRMED', matchIds: [A], message: expect.stringContaining('belum dimulai') });
      expect(Math.abs(Date.parse(status.asOf) - Date.now())).toBeLessThan(10_000);

      // A starts now, 20 minutes late: it holds court 1 and Andi until about now + 30.
      expect((await startMatch(world, A)).status).toBe(200);
      const after = liveStatusSchema.parse((await live(world)).body.data);
      const fixture = (id: string) => after.fixtures.find((entry) => entry.matchId === id)!;
      expect(fixture(A)).toMatchObject({ lifecycle: 'RUNNING', operational: 'DELAYED', estimated: true, plannedStart: iso(base), courtId: world.court.one });
      expect(fixture(A).startDelayMinutes).toBeGreaterThanOrEqual(19);
      expect(Date.parse(fixture(A).projectedEnd!) - Date.parse(fixture(A).actualStart!)).toBeGreaterThanOrEqual(30 * minute);
      expect(fixture(B)).toMatchObject({ lifecycle: 'SCHEDULED_NOT_STARTED', operational: 'AT_RISK', estimated: true });
      expect(fixture(D)).toMatchObject({ operational: 'ON_TIME' });
      const codes = after.findings.map((finding) => `${finding.severity}:${finding.code}:${finding.matchIds.join('>')}`);
      expect(codes).toEqual(expect.arrayContaining([`PROJECTED:RESOURCE_RELEASE_RISK:${B}>${A}`, `PROJECTED:PARTICIPANT_BUSY_RISK:${C}>${A}`, `INFO:UNCERTAIN_END:${A}`]));
      expect(after.findings.some((finding) => finding.severity === 'CONFIRMED' && finding.matchIds[0] === D)).toBe(false);
      expect(after.courts.find((court) => court.courtId === world.court.one)).toMatchObject({ runningMatchId: A, estimated: true, nextMatchId: B });
      expect(after.affectedMatchIds.sort()).toEqual([B, C].sort());
      expect(after.recommendation).toMatchObject({ action: 'REPLAN', strategy: 'MINIMAL_DISRUPTION' });
      // Reading the live view writes nothing.
      expect((await world.rowOf(B)).scheduledAt).not.toBeNull();
    });

    it('replans with minimal disruption: only the held-up bookings move, the running match stays, and S4 applies it', async () => {
      const { world, base, A, B, C, D } = await liveWorld();
      await startMatch(world, A).then((response) => expect(response.status).toBe(200));
      const revision = await revisionOf(world.tournamentId);
      const generated = await replan(world, { strategy: 'MINIMAL_DISRUPTION', reason: 'Pertandingan #1 mulai terlambat' });
      expect(generated.status, JSON.stringify(generated.body)).toBe(201);
      const run = generated.body.data;
      expect(run).toMatchObject({ status: 'DRAFT', solver: 'greedy-local-search@1.1.0+live', baseScheduleRevision: revision });
      expect(run.parameters).toMatchObject({ mode: 'LIVE', strategy: 'MINIMAL_DISRUPTION', reason: 'Pertandingan #1 mulai terlambat' });
      const metrics = liveReplanMetricsSchema.parse(run.metrics.live);
      expect(metrics).toMatchObject({ stage: 'AFFECTED_ONLY', affectedMatchIds: [B, C].sort(), preservedMatchIds: [A] });
      expect(metrics.changedMatchIds.sort()).toEqual([B, C].sort());
      expect(metrics.totalShiftMinutes).toBeGreaterThan(0);
      // New starts sit on the 5-minute grid; the do-nothing projection does not, so allow that rounding.
      expect(metrics.plan.totalDelayMinutes).toBeLessThanOrEqual(metrics.doNothing.totalDelayMinutes + 5 * metrics.changedCount);
      // Nothing published moved yet.
      expect((await world.rowOf(B)).scheduledAt).not.toBeNull();
      expect(await revisionOf(world.tournamentId)).toBe(revision);

      const preview = (await request(app).get(`/api/v1/admin/schedule-runs/${run.id}/preview`).set(world.headers)).body.data;
      const classOf = (id: string) => preview.fixtures.find((entry: { matchId: string }) => entry.matchId === id).classification;
      expect([classOf(A), classOf(B), classOf(C), classOf(D)]).toEqual(['PRESERVED_LOCKED', 'RESCHEDULED', 'RESCHEDULED', 'UNCHANGED']);
      expect(preview.validation.eligible).toBe(true);

      const before = await world.rowOf(A);
      const applied = await applyRun(world, run.id);
      expect(applied.status, JSON.stringify(applied.body)).toBe(200);
      expect(applied.body.data.changedMatchIds.sort()).toEqual([B, C].sort());
      // The running match is untouched; B waits for court 1, C for Andi's rest, D stays.
      const after = await world.rowOf(A);
      expect(after).toMatchObject({ courtId: before.courtId, scheduledAt: before.scheduledAt, status: 'IN_PROGRESS', revision: before.revision });
      const projectedEnd = Date.parse(after.startedAt!) + 30 * minute;
      const b = await world.rowOf(B);
      const c = await world.rowOf(C);
      if (b.courtId === world.court.one) expect(Date.parse(b.scheduledAt!)).toBeGreaterThanOrEqual(projectedEnd + 5 * minute);
      expect(Date.parse(c.scheduledAt!)).toBeGreaterThanOrEqual(projectedEnd + 10 * minute);
      expect(new Date((await world.rowOf(D)).scheduledAt!).getTime()).toBe(base + 100 * minute);
      expect(await revisionOf(world.tournamentId)).toBe(revision + 1);
      expect((await world.auditOf(run.id)).map((entry) => entry.action)).toEqual(expect.arrayContaining(['CREATE_SCHEDULE_RUN', 'APPLY_SCHEDULE_RUN']));
      expect(liveStatusSchema.parse((await live(world)).body.data).affectedMatchIds).toEqual([]);
    });

    it('optimises the remaining schedule more broadly, and is deterministic for the same moment and seed', async () => {
      const { world, A } = await liveWorld();
      await startMatch(world, A).then((response) => expect(response.status).toBe(200));
      const fixed = new Date();
      const service = createSchedulingService({ ...createApplicationContext(config, connection.db, connection), now: () => fixed });
      const actor: Principal = { id: world.owner.id, email: world.owner.email };
      const first = await service.generateLiveReplan(world.tournamentId, { strategy: 'OPTIMIZE_REMAINING' }, actor);
      const second = await service.generateLiveReplan(world.tournamentId, { strategy: 'OPTIMIZE_REMAINING' }, actor);
      expect(liveReplanMetricsSchema.parse(first.metrics.live)).toMatchObject({ stage: 'ALL_FUTURE', preservedMatchIds: [A] });
      expect(second.assignments).toEqual(first.assignments);
      expect(first.assignments.find((assignment) => assignment.matchId === A)).toMatchObject({ courtId: world.court.one, locked: true });
    });

    it('refuses to apply a live replan once a planned match starts or finishes, a court closes, or its times have passed', async () => {
      // A match in the plan starts after generation.
      {
        const { world, A, D } = await liveWorld();
        await startMatch(world, A);
        const run = (await replan(world, { strategy: 'MINIMAL_DISRUPTION' })).body.data;
        expect((await startMatch(world, D)).status).toBe(200);
        const refused = await applyRun(world, run.id);
        expect(refused.status).toBe(409);
        expect(refused.body.error.code).toBe('SCHEDULE_RUN_STALE');
        expect((await world.rowOf(D)).status).toBe('IN_PROGRESS');
        // Regenerating from the new reality works and keeps both running matches.
        const again = (await replan(world, { strategy: 'MINIMAL_DISRUPTION' })).body.data;
        expect(liveReplanMetricsSchema.parse(again.metrics.live).preservedMatchIds.sort()).toEqual([A, D].sort());
        expect((await applyRun(world, again.id)).status).toBe(200);
      }
      // The running match finishes after generation.
      {
        const { world, A } = await liveWorld();
        await startMatch(world, A);
        const run = (await replan(world, { strategy: 'MINIMAL_DISRUPTION' })).body.data;
        const row = await world.rowOf(A);
        await connection.db.update(matches).set({ status: 'COMPLETED', resultType: 'NORMAL', winnerTeamId: row.homeTeamId, completedAt: new Date().toISOString() }).where(eq(matches.id, A));
        expect((await applyRun(world, run.id)).body.error.code).toBe('SCHEDULE_RUN_STALE');
      }
      // A court closes after generation.
      {
        const { world, A } = await liveWorld();
        await startMatch(world, A);
        const run = (await replan(world, { strategy: 'MINIMAL_DISRUPTION' })).body.data;
        await request(app).post(`/api/v1/admin/courts/${world.court.two}/unavailability`).set(world.headers).send({ startsAt: iso(Date.now()), endsAt: iso(Date.now() + 3 * 60 * minute), reason: 'Atap bocor' }).expect(201);
        const refused = await applyRun(world, run.id);
        expect(refused.body.error).toMatchObject({ code: 'SCHEDULE_RUN_STALE', details: { blockers: expect.arrayContaining([expect.objectContaining({ reason: 'REVISION_MOVED' })]) } });
      }
      // A plan made half an hour ago: its new times have passed.
      {
        const { world, A } = await liveWorld();
        await startMatch(world, A);
        const earlier = new Date(Date.now() - 30 * minute);
        const service = createSchedulingService({ ...createApplicationContext(config, connection.db, connection), now: () => earlier });
        const run = await service.generateLiveReplan(world.tournamentId, { strategy: 'OPTIMIZE_REMAINING' }, { id: world.owner.id, email: world.owner.email });
        const refused = await applyRun(world, run.id);
        expect(refused.status).toBe(409);
        expect(refused.body.error.details.blockers.map((blocker: { reason: string }) => blocker.reason)).toContain('PAST_START');
      }
    });

    it('re-checks court occupancy of running matches when applying any run, not only the published plan', async () => {
      const { world, base, A, B, C, D } = await liveWorld();
      await startMatch(world, A);
      // A hand-made run puts B on court 1 right after A's *planned* end: fine on paper, not now.
      const service = createSchedulingService(createApplicationContext(config, connection.db, connection));
      const run = await service.createRun(world.tournamentId, {
        solver: 'hand@1', seed: null, parameters: {}, metrics: {}, violations: [],
        assignments: [
          { matchId: A, courtId: world.court.one, scheduledAt: iso(base), plannedDurationMinutes: 30 },
          { matchId: B, courtId: world.court.one, scheduledAt: iso(base + 35 * minute), plannedDurationMinutes: 30 },
          { matchId: C, courtId: world.court.two, scheduledAt: iso(base + 120 * minute), plannedDurationMinutes: 30 },
          { matchId: D, courtId: world.court.two, scheduledAt: iso(base + 100 * minute), plannedDurationMinutes: 30 },
        ],
      }, { id: world.owner.id, email: world.owner.email });
      const refused = await applyRun(world, run.id);
      expect(refused.status).toBe(409);
      expect(refused.body.error.code).toBe('COURT_OCCUPIED');
    });

    it('lets a scorer and an admin race without deadlock or a half-applied plan', async () => {
      const { world, A, D } = await liveWorld();
      await startMatch(world, A);
      const run = (await replan(world, { strategy: 'MINIMAL_DISRUPTION' })).body.data;
      const revision = await revisionOf(world.tournamentId);
      const [applied, started] = await Promise.all([applyRun(world, run.id), startMatch(world, D)]);
      expect([200, 409]).toContain(applied.status);
      expect([200, 409]).toContain(started.status);
      const valid = await connection.db.transaction(async (transaction) => validateSchedule({ ...(await loadTournamentSchedule(transaction, world.tournamentId)), items: (await loadTournamentSchedule(transaction, world.tournamentId)).baseline }));
      expect(valid.valid).toBe(true);
      expect(await revisionOf(world.tournamentId)).toBe(applied.status === 200 ? revision + 1 : revision);
    });

    it('treats ties, relays and walkovers by what actually happened', async () => {
      const world = await schedulingWorld();
      const base = T0();
      const bt = await world.category('BT', 'DOUBLES', { rosterSize: 2 });
      const squad = async (name: string) => world.team(bt, name, [await world.player(`${name} 1`), await world.player(`${name} 2`)], true);
      const tie = await world.tie(bt, await squad('A'), await squad('B'));
      const ms = await world.category('MS', 'SINGLES');
      const walkover = await world.fixture(ms, await world.team(ms, 'W1', [await world.player('W1')]), await world.team(ms, 'W2', [await world.player('W2')]));
      await world.schedule(tie.id, { courtId: world.court.one, scheduledAt: iso(base) }).expect(200);
      await world.schedule(walkover, { courtId: world.court.two, scheduledAt: iso(base) }).expect(200);
      // The tie's first rubber started 10 minutes late; the singles was a walkover (never played).
      await connection.db.update(matches).set({ status: 'IN_PROGRESS', startedAt: iso(base + 10 * minute) }).where(eq(matches.id, tie.id));
      const winner = (await world.rowOf(walkover)).homeTeamId!;
      const loser = (await world.rowOf(walkover)).awayTeamId!;
      await connection.db.update(matches).set({ status: 'COMPLETED', resultType: 'WALKOVER', winnerTeamId: winner, walkoverAgainstTeamId: loser, completedAt: iso(base + 1 * minute) }).where(eq(matches.id, walkover));
      const status = liveStatusSchema.parse((await live(world)).body.data);
      const tieState = status.fixtures.find((entry) => entry.matchId === tie.id)!;
      expect(tieState).toMatchObject({ kind: 'TIE', lifecycle: 'RUNNING', plannedDurationMinutes: 90, actualStart: iso(base + 10 * minute), projectedEnd: iso(base + 100 * minute), startDelayMinutes: 10 });
      expect(status.fixtures.find((entry) => entry.matchId === walkover)).toMatchObject({ lifecycle: 'COMPLETED', operational: 'DONE', actualStart: null });

      const f = await relayFixture();
      const [relay] = await fixtures(f);
      const court = await f.send(`tournaments/${f.tournamentId}/courts`, { name: 'Lapangan Estafet' });
      const relayBase = T0();
      await f.send(`tournaments/${f.tournamentId}/sessions`, { label: 'Hari ini', startsAt: iso(relayBase - 60 * minute), endsAt: iso(relayBase + 6 * 60 * minute) });
      await request(app).patch(`/api/v1/admin/matches/${relay!.id}/schedule`).set(f.auth).send({ courtId: court.id, scheduledAt: iso(relayBase) }).expect(200);
      await connection.db.update(matches).set({ status: 'IN_PROGRESS', startedAt: iso(relayBase) }).where(eq(matches.id, relay!.id));
      const relayStatus = liveStatusSchema.parse((await live({ tournamentId: f.tournamentId, headers: f.auth })).body.data);
      const relayState = relayStatus.fixtures.find((entry) => entry.matchId === relay!.id)!;
      expect(relayState).toMatchObject({ lifecycle: 'RUNNING' });
      // One match length, from its actual start (or later if it has run over): an estimate.
      expect(relayState.estimated).toBe(true);
      expect(Date.parse(relayState.projectedEnd!)).toBeGreaterThanOrEqual(relayBase + relayState.plannedDurationMinutes * minute);
    });

    it('marks unknown knockout participants as provisional and fences live operations by tenant', async () => {
      const world = await schedulingWorld();
      const bracket = await eightTeamKnockout(world);
      const status = liveStatusSchema.parse((await live(world)).body.data);
      expect(status.unresolvedMatchIds).toEqual(expect.arrayContaining([...bracket.semiFinals, bracket.final]));
      expect(status.recommendation.action).toBe('NONE');
      const outsider = await seedMember('ADMIN', `s6-outsider-${randomUUID()}@example.test`);
      const outsiderAuth = bearer((await login(outsider.email, outsider.password)).token);
      expect((await request(app).get(`/api/v1/admin/tournaments/${world.tournamentId}/live`).set(outsiderAuth)).status).toBe(403);
      expect((await request(app).post(`/api/v1/admin/tournaments/${world.tournamentId}/live-replans`).set(outsiderAuth).send({ strategy: 'MINIMAL_DISRUPTION' })).status).toBe(403);
      expect((await replan(world, { strategy: 'SOMETHING' })).status).toBe(400);
    });
  });
});
