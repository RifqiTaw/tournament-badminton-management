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
  matchRallyLogs,
  matchSets,
  relaySegments,
  playerAffiliations,
  players,
  playerStewardships,
  refreshSessions,
  registrations,
  stages,
  teamMembers,
  teams,
  testDatabaseUrl,
  tournamentCategories,
  tournamentConfigurations,
  tournaments,
  users,
} from '@tournament/database';
import { bracketViewSchema, matchDetailSchema, type MatchDetail, type RelayCommandRequest } from '@tournament/contracts';
import { DEFAULT_EXAMPLE_CONFIGURATION } from '@tournament/domain';
import argon2 from 'argon2';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.js';
import { createApplicationContext } from '../../src/application/context.js';
import { createRealtimeFeed } from '../../src/realtime/feed.js';
import type { ApiConfig } from '../../src/config.js';
import { tmsEventSchema, type TmsClient } from '../../src/integrations/tms-client.js';
import { buildXlsx, ORDER_OF_PLAY_HEADER } from '../support/xlsx-fixture.js';

const connection = createDatabase(testDatabaseUrl());
const config: ApiConfig = {
  OPEN_REGISTRATION: true,
  PLATFORM_OWNER_EMAILS: [],
  STATUS_VIEWER_EMAILS: [],
  NODE_ENV: 'test',
  HOST: '127.0.0.1',
  PORT: 3001,
  PUBLIC_RATE_LIMIT_PER_MINUTE: 120, PUBLIC_LIVE_MODE: 'NORMAL',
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

  it('still accepts a refresh token for a moment after it was replaced, but never after sign-out or the grace', async () => {
    const user = await seedMember('ADMIN', `grace-${randomUUID()}@example.test`);
    const signedIn = await login(user.email, user.password);
    // The answer carrying the new cookie was lost: the client retries with the old one.
    expect((await request(app).post('/api/v1/auth/refresh').set('Cookie', signedIn.cookie)).status).toBe(200);
    const retried = await request(app).post('/api/v1/auth/refresh').set('Cookie', signedIn.cookie);
    expect(retried.status).toBe(200);
    expect(retried.headers['set-cookie']).toBeDefined();

    const refreshWith = (cookie: unknown) => request(app).post('/api/v1/auth/refresh').set('Cookie', cookie as string[]);
    const age = async (milliseconds: number) => {
      const longAgo = new Date(Date.now() - milliseconds).toISOString();
      const sessions = await connection.db.select().from(refreshSessions).where(eq(refreshSessions.userId, user.id));
      for (const session of sessions) if (session.revokedAt !== null) await connection.db.update(refreshSessions).set({ revokedAt: longAgo }).where(eq(refreshSessions.id, session.id));
    };

    // Past the grace it still works while the replacement was never used (the answer was lost).
    await age(120_000);
    const late = await refreshWith(signedIn.cookie);
    expect(late.status).toBe(200);

    // Once the device has used its replacement, the old token is refused.
    expect((await refreshWith(late.headers['set-cookie'])).status).toBe(200);
    await age(120_000);
    expect((await refreshWith(signedIn.cookie)).status).toBe(401);

    // A day later an unused replacement no longer helps.
    const stale = await login(user.email, user.password);
    expect((await refreshWith(stale.cookie)).status).toBe(200);
    await age(25 * 60 * 60 * 1000);
    expect((await refreshWith(stale.cookie)).status).toBe(401);

    // Signing out with the replacement ends the old token too.
    const left = await login(user.email, user.password);
    const next = await refreshWith(left.cookie);
    expect((await request(app).post('/api/v1/auth/logout').set('Cookie', next.headers['set-cookie'] as unknown as string[])).status).toBeLessThan(300);
    await age(120_000);
    expect((await refreshWith(left.cookie)).status).toBe(401);

    // A signed-out session gets no grace at all.
    const other = await login(user.email, user.password);
    expect((await request(app).post('/api/v1/auth/logout').set('Cookie', other.cookie)).status).toBeLessThan(300);
    expect((await request(app).post('/api/v1/auth/refresh').set('Cookie', other.cookie)).status).toBe(401);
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

  it('serves the teams of every category of a published tournament at once, without private data', async () => {
    const community = await seedCommunity();
    const tournamentId = randomUUID();
    const categoryIds = [randomUUID(), randomUUID()];
    await connection.db.insert(tournaments).values({ id: tournamentId, communityId: community.id, slug: 'public-teams-test', name: 'Public Teams Test', drawSeed: 1, publishedAt: new Date().toISOString() });
    for (const [index, categoryId] of categoryIds.entries()) {
      await connection.db.insert(tournamentCategories).values({ id: categoryId, tournamentId, name: `Singles ${index}`, code: `S${index}`, discipline: 'SINGLES', format: 'GROUP_KNOCKOUT', displayOrder: index });
      await connection.db.insert(tournamentConfigurations).values({ id: randomUUID(), tournamentId, categoryId, ...DEFAULT_EXAMPLE_CONFIGURATION });
      await connection.db.insert(teams).values({ id: randomUUID(), categoryId, displayName: `Team ${index}` });
    }

    const response = await request(app).get('/api/v1/public/tournaments/public-teams-test/teams').expect(200);
    expect(response.body.data.map((team: { categoryId: string; displayName: string }) => [team.categoryId, team.displayName])).toEqual([[categoryIds[0], 'Team 0'], [categoryIds[1], 'Team 1']]);
    expect(response.body.data[0]).not.toHaveProperty('registrationId');
    await connection.db.update(tournaments).set({ publishedAt: null }).where(eq(tournaments.id, tournamentId));
    await request(app).get('/api/v1/public/tournaments/public-teams-test/teams').expect(404);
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
    await grantMembership(community.id, scorer.id, 'MEMBER');
    const tournamentId = randomUUID();
    const categoryId = randomUUID();
    const stageId = randomUUID();
    const groupId = randomUUID();
    const teamA = randomUUID();
    const teamB = randomUUID();
    const teamC = randomUUID();
    await connection.db.insert(tournaments).values({ id: tournamentId, communityId: community.id, slug: 'live-test', name: 'Live Test', drawSeed: 1 });
    const courtId = randomUUID();
    await connection.db.insert(courts).values({ id: courtId, tournamentId, name: 'Court 1' });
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
      { id: firstMatchId, tournamentId, categoryId, stageId, groupId, courtId, roundNumber: 1, roundLabel: 'Round 1', matchNumber: 1, homeTeamId: teamA, awayTeamId: teamB, assignedScorerId: scorer.id, scoringRulesSnapshot: DEFAULT_EXAMPLE_CONFIGURATION.scoring },
      { id: secondMatchId, tournamentId, categoryId, stageId, groupId, roundNumber: 2, roundLabel: 'Round 2', matchNumber: 2, homeTeamId: teamA, awayTeamId: teamC, assignedScorerId: scorer.id, scoringRulesSnapshot: DEFAULT_EXAMPLE_CONFIGURATION.scoring },
    ]);

    const assigned = await request(app).get(`/api/v1/scorer/tournaments/${tournamentId}/courts/${courtId}/queue`).set(bearer(token));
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
    await grantMembership(community.id, scorer.id, 'MEMBER');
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

describe('group fixture order', () => {
  async function groupStage(orderingMethod: 'CIRCLE' | 'MANUAL') {
    const admin = await seedMember('ADMIN', `order-${orderingMethod.toLowerCase()}@example.test`);
    const headers = bearer((await login(admin.email, admin.password)).token);
    const tournament = await request(app).post('/api/v1/admin/tournaments').set(headers).send({ name: `Order ${orderingMethod}`, slug: `order-${orderingMethod.toLowerCase()}`, communityId: admin.communityId });
    const tournamentId = tournament.body.data.id as string;
    const configuration = {
      ...twoTeamConfiguration(),
      groupStage: { ...twoTeamConfiguration().groupStage, groupCount: 2, teamsPerGroup: 4, orderingMethod },
    };
    const category = await request(app).post(`/api/v1/admin/tournaments/${tournamentId}/categories`).set(headers).send({ name: 'Open', code: 'O', discipline: 'SINGLES', format: 'GROUP_KNOCKOUT', minTeams: 8, configuration });
    expect(category.status, JSON.stringify(category.body)).toBe(201);
    const categoryId = category.body.data.id as string;
    await connection.db.insert(teams).values(Array.from({ length: 8 }, (_, index) => ({ id: randomUUID(), categoryId, displayName: `Tim ${index + 1}` })));
    const plan = await request(app).post(`/api/v1/admin/categories/${categoryId}/stages`).set({ ...headers, 'Idempotency-Key': randomUUID() }).send({});
    const stageId = (plan.body.data as Array<{ id: string; type: string }>).find((stage) => stage.type === 'GROUP')!.id;
    const activated = await request(app).post(`/api/v1/admin/stages/${stageId}/activate`).set({ ...headers, 'Idempotency-Key': randomUUID() }).send({ drawSeed: 5 });
    expect(activated.status, JSON.stringify(activated.body) + JSON.stringify(plan.body)).toBe(200);
    const fixtures = async () => (await request(app).get('/api/v1/admin/matches').query({ stageId }).set(headers)).body.data as Array<{ id: string; groupId: string; roundNumber: number; matchNumber: number; homeTeamId: string; awayTeamId: string }>;
    return { headers, stageId, fixtures, categoryId };
  }

  it('switches between automatic and manual order after the draw, without unlocking the rest of the group rules', async () => {
    const { headers, stageId, fixtures, categoryId } = await groupStage('CIRCLE');
    const current = (await request(app).get(`/api/v1/admin/categories/${categoryId}/configuration`).set(headers)).body.data;
    const save = (groupStage: Record<string, unknown>) =>
      request(app).put(`/api/v1/admin/categories/${categoryId}/configuration`).set(headers).send({ configuration: { ...current, groupStage: { ...current.groupStage, ...groupStage } } });

    // The play order changes freely while the stage runs…
    const toManual = await save({ orderingMethod: 'MANUAL' });
    expect(toManual.status, JSON.stringify(toManual.body)).toBe(200);
    const reversed = (await fixtures()).sort((a, b) => b.matchNumber - a.matchNumber).map((fixture) => fixture.id);
    const reordered = await request(app).put(`/api/v1/admin/stages/${stageId}/fixture-order`).set({ ...headers, 'Idempotency-Key': randomUUID() }).send({ matchIds: reversed });
    expect(reordered.status, JSON.stringify(reordered.body)).toBe(200);

    // …and back to automatic re-interleaves the rounds at once.
    const latest = (await request(app).get(`/api/v1/admin/categories/${categoryId}/configuration`).set(headers)).body.data;
    const back = await request(app).put(`/api/v1/admin/categories/${categoryId}/configuration`).set(headers).send({ configuration: { ...latest, groupStage: { ...latest.groupStage, orderingMethod: 'CIRCLE' } } });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect((await fixtures()).sort((a, b) => a.matchNumber - b.matchNumber).map((fixture) => fixture.roundNumber)).toEqual([1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3]);

    // Knockout rules are still open during the group stage; an untouched group section
    // must not count as changed just because its stored keys come back in another order.
    const knockoutEdit = await request(app).put(`/api/v1/admin/categories/${categoryId}/configuration`).set(headers)
      .send({ configuration: { ...back.body.data, knockout: { ...back.body.data.knockout, thirdPlaceMatch: !back.body.data.knockout.thirdPlaceMatch } } });
    expect(knockoutEdit.status, JSON.stringify(knockoutEdit.body)).toBe(200);

    // The other group rules stay locked.
    const locked = await save({ groupCount: 3 });
    expect(locked.status).toBe(409);
    expect(locked.body.error.code).toBe('CONFIGURATION_LOCKED');
  });

  it('numbers fixtures round by round across groups, so no team is booked into consecutive slots', async () => {
    const { fixtures } = await groupStage('CIRCLE');
    const played = (await fixtures()).sort((a, b) => a.matchNumber - b.matchNumber);
    expect(played.map((fixture) => fixture.roundNumber)).toEqual([1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3]);
    // Each round of four is four distinct pairs: two groups × two matches, no team twice.
    for (let start = 0; start < played.length; start += 4) {
      const teamIds = played.slice(start, start + 4).flatMap((fixture) => [fixture.homeTeamId, fixture.awayTeamId]);
      expect(new Set(teamIds).size).toBe(8);
    }
  });

  it('lets a manually ordered stage set its own play order, and only with every fixture once', async () => {
    const { headers, stageId, fixtures } = await groupStage('MANUAL');
    const reversed = (await fixtures()).sort((a, b) => b.matchNumber - a.matchNumber).map((fixture) => fixture.id);
    const saved = await request(app).put(`/api/v1/admin/stages/${stageId}/fixture-order`).set({ ...headers, 'Idempotency-Key': randomUUID() }).send({ matchIds: reversed });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect((await fixtures()).sort((a, b) => a.matchNumber - b.matchNumber).map((fixture) => fixture.id)).toEqual(reversed);

    const partial = await request(app).put(`/api/v1/admin/stages/${stageId}/fixture-order`).set({ ...headers, 'Idempotency-Key': randomUUID() }).send({ matchIds: reversed.slice(1) });
    expect(partial.status).toBe(400);
    expect(partial.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('keeps an automatically ordered stage automatic', async () => {
    const { headers, stageId, fixtures } = await groupStage('CIRCLE');
    const ids = (await fixtures()).map((fixture) => fixture.id);
    const refused = await request(app).put(`/api/v1/admin/stages/${stageId}/fixture-order`).set({ ...headers, 'Idempotency-Key': randomUUID() }).send({ matchIds: ids });
    expect(refused.status).toBe(409);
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

    // A test run thrown away: the bracket first, then the groups, and the draw can be made again.
    const reset = (stageId: string) => request(app).post(`/api/v1/admin/stages/${stageId}/reset`).set({ ...headers, 'Idempotency-Key': randomUUID() }).send({ reason: 'Data tes', force: true });
    const categoryStatus = async () => (await connection.db.select({ status: tournamentCategories.status }).from(tournamentCategories).where(eq(tournamentCategories.id, categoryId)))[0]!.status;
    expect((await reset(groupStageId)).status).toBe(409);
    expect((await reset(knockoutStageId)).status).toBe(200);
    expect(await categoryStatus()).toBe('GROUP_STAGE');
    expect((await reset(groupStageId)).status).toBe(200);
    expect(await categoryStatus()).toBe('REGISTRATION');
    expect((await request(app).get('/api/v1/admin/matches').query({ categoryId }).set(headers)).body.data).toEqual([]);
    await request(app).post(`/api/v1/admin/stages/${groupStageId}/activate`).set({ ...headers, 'Idempotency-Key': randomUUID() }).send({ drawSeed: 9 }).expect(200);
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
    await connection.db.insert(matches).values({ id: matchId, tournamentId, categoryId, stageId, groupId, roundNumber: 1, roundLabel: 'Round 1', matchNumber: 1, homeTeamId, awayTeamId, status: 'COMPLETED', resultType: 'NORMAL', winnerTeamId: homeTeamId, homeSetsWon: 2, completedAt: '2026-01-02T03:04:05.000Z', scoringRulesSnapshot: DEFAULT_EXAMPLE_CONFIGURATION.scoring });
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
    // It ended when it ended: the scoresheet's end time and duration stay.
    expect(corrected.body.data.completedAt).toBe('2026-01-02T03:04:05.000Z');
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
    expect(tooFew.body.error).toMatchObject({ code: 'VALIDATION_FAILED', message: expect.stringContaining('minimal 4 pemain') });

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

  it('lets squads differ in size inside the range, and moves the range only while every squad fits', async () => {
    const admin = await seedMember('ADMIN', 'roster-range-admin@example.test');
    const { token } = await login(admin.email, admin.password);
    const headers = bearer(token);
    const { categoryId } = await teamCategory(headers, admin.communityId, 'Roster Range Open', 2);
    const limit = (body: Record<string, unknown>) => request(app).patch(`/api/v1/admin/categories/${categoryId}`).set(headers).send(body);
    const register = (displayName: string, playerIds: string[]) => request(app).post(`/api/v1/admin/categories/${categoryId}/teams`).set(headers).send({ displayName, playerIds });
    const ids = await createPlayers(headers, admin.communityId, ['Ani', 'Bima', 'Caca', 'Doni', 'Eka', 'Fajar', 'Gina']);

    await limit({ rosterMaxSize: 1 }).expect(400);
    await limit({ rosterMaxSize: 4 }).expect(200);
    await register('Pendek', ids.slice(0, 2)).expect(201);
    await register('Panjang', ids.slice(2, 6)).expect(201);
    const tooMany = await register('Kebanyakan', [ids[6]!, ids[0]!, ids[1]!, ids[2]!, ids[3]!]);
    expect(tooMany.body.error.message).toContain('2 sampai 4 pemain');

    const tooTight = await limit({ rosterMaxSize: 3 });
    expect(tooTight.status).toBe(400);
    expect(tooTight.body.error.message).toContain('Panjang');
    await limit({ rosterSize: 3 }).expect(400);
    const open = await limit({ rosterMaxSize: null });
    expect(open.status, JSON.stringify(open.body)).toBe(200);
    expect(open.body.data).toMatchObject({ rosterSize: 2, rosterMaxSize: null });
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

  it('carries a partai\'s gender onto the rubber and checks lineups against the players\' profiles', async () => {
    const { headers, communityId } = await organiser('ties-gender@example.test');
    const rubberKinds = [{ discipline: 'DOUBLES', gender: 'MALE' }, { discipline: 'DOUBLES', gender: 'MIXED' }, { discipline: 'SINGLES', gender: 'FEMALE' }];
    const { categoryId, squads } = await teamNormalCategory(headers, communityId, { squads: 2, tieRubbers: rubberKinds });
    // Slots 0 and 1 are men, slot 2 a woman, slot 3 never filled in.
    for (const squad of squads) {
      for (const [slot, gender] of (['MALE', 'MALE', 'FEMALE'] as const).entries()) {
        await request(app).put(`/api/v1/admin/communities/${communityId}/player-profiles/${squad.playerIds[slot]}`).set(headers).send({ gender }).expect(200);
      }
    }
    const listed = (await request(app).get(`/api/v1/admin/categories/${categoryId}/teams`).set(headers)).body.data as Array<{ roster: Array<{ gender: string | null }> }>;
    expect(listed[0]!.roster.map((entry) => entry.gender)).toEqual(['MALE', 'MALE', 'FEMALE', null]);

    const group = (await planStages(headers, categoryId)).find((stage) => stage.type === 'GROUP')!;
    await request(app).post(`/api/v1/admin/stages/${group.id}/activate`).set(headers).send({}).expect(200);
    const tie = ((await request(app).get('/api/v1/admin/matches').query({ categoryId }).set(headers)).body.data as MatchRow[])[0]!;
    const home = squads.find((squad) => squad.id === tie.homeTeamId)!.playerIds;
    const away = squads.find((squad) => squad.id === tie.awayTeamId)!.playerIds;
    const rubbers = await rubbersOf(headers, tie.id);
    expect(rubbers.map((rubber) => (rubber as MatchRow & { rubberGender: string | null }).rubberGender)).toEqual(['MALE', 'MIXED', 'FEMALE']);
    const [men, mixed, women] = rubbers;
    const pair = (squad: string[], slots: number[]) => slots.map((slot) => squad[slot]!);

    const wrong = await setLineup(headers, men!.id, pair(home, [0, 2]), pair(away, [0, 1]));
    expect(wrong.status, JSON.stringify(wrong.body)).toBe(422);
    expect(wrong.body.error).toMatchObject({ code: 'INVALID_LINEUP', message: expect.stringContaining('Partai putra') });
    const unknown = await setLineup(headers, women!.id, pair(home, [3]), pair(away, [2]));
    expect(unknown.body.error.message).toContain('belum diisi');
    await setLineup(headers, men!.id, pair(home, [0, 1]), pair(away, [0, 1])).expect(200);
    await setLineup(headers, mixed!.id, pair(home, [0, 1]), pair(away, [0, 2])).expect(422);
    await setLineup(headers, mixed!.id, pair(home, [0, 2]), pair(away, [1, 2])).expect(200);
    await setLineup(headers, women!.id, pair(home, [2]), pair(away, [2])).expect(200);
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

  it('erases the results of a drawn tie: one partai, then the whole tie, taking the winner back out of the final', async () => {
    const { headers, communityId } = await organiser('ties-reset@example.test');
    const { tournamentId, categoryId, squads } = await teamNormalCategory(headers, communityId, { squads: 4, knockout: true });
    const bracketMatches = await bracketOf(headers, tournamentId, categoryId);
    const tie = bracketMatches.find((match) => match.roundNumber === 1 && match.homeTeamId === squads[0]!.id)!;
    const final = bracketMatches.find((match) => match.roundNumber === 2)!;
    const home = squads.find((squad) => squad.id === tie.homeTeamId)!;
    const away = squads.find((squad) => squad.id === tie.awayTeamId)!;
    const rubbers = await rubbersOf(headers, tie.id);
    await lineUpDistinct(headers, rubbers, home, away);
    await playRubber(headers, rubbers[0]!.id, 'HOME');
    await playRubber(headers, rubbers[1]!.id, 'HOME');
    expect((await matchOf(headers, final.id)).homeTeamId).toBe(home.id);
    const reset = (path: string) => request(app).post(`/api/v1/admin/${path}`).set({ ...headers, 'Idempotency-Key': randomUUID() }).send({ reason: 'Tes' });

    expect((await reset(`matches/${rubbers[0]!.id}/reset-result`)).status).toBe(200);
    expect(await matchOf(headers, tie.id)).toMatchObject({ status: 'IN_PROGRESS', winnerTeamId: null, homeRubbersWon: 1, awayRubbersWon: 0 });
    expect((await rubbersOf(headers, tie.id)).map((rubber) => rubber.status)).toEqual(['SCHEDULED', 'COMPLETED', 'SCHEDULED']);
    expect((await matchOf(headers, final.id)).homeTeamId).toBeNull();
    expect((await rubbersOf(headers, final.id)).every((rubber) => rubber.homeTeamId === null)).toBe(true);

    await playRubber(headers, rubbers[0]!.id, 'HOME');
    expect((await matchOf(headers, final.id)).homeTeamId).toBe(home.id);

    const whole = await reset(`matches/${tie.id}/reset-result`);
    expect(whole.status, JSON.stringify(whole.body)).toBe(200);
    expect(whole.body.data).toMatchObject({ status: 'SCHEDULED', winnerTeamId: null, homeRubbersWon: 0, awayRubbersWon: 0 });
    expect((await rubbersOf(headers, tie.id)).map((rubber) => [rubber.status, rubber.homeSetsWon])).toEqual([['SCHEDULED', 0], ['SCHEDULED', 0], ['SCHEDULED', 0]]);
    expect((await matchOf(headers, final.id)).homeTeamId).toBeNull();

    await playRubber(headers, rubbers[0]!.id, 'HOME');
    const all = await reset(`categories/${categoryId}/reset-results`);
    expect(all.status, JSON.stringify(all.body)).toBe(200);
    expect(all.body.data).toEqual({ reset: 1 });

    // The whole bracket of ties, partai and all, can be thrown away too.
    await playRubber(headers, rubbers[0]!.id, 'HOME');
    const [fixture] = await connection.db.select({ stageId: matches.stageId }).from(matches).where(eq(matches.id, tie.id));
    const thrown = await request(app).post(`/api/v1/admin/stages/${fixture!.stageId}/reset`).set({ ...headers, 'Idempotency-Key': randomUUID() }).send({ reason: 'Data tes', force: true });
    expect(thrown.status, JSON.stringify(thrown.body)).toBe(200);
    expect(await connection.db.select().from(matches).where(eq(matches.categoryId, categoryId))).toEqual([]);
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

  it('removes a withdrawing squad\'s tie and all its rubbers, played ones included, when group results are voided', async () => {
    const { headers, communityId } = await organiser('ties-withdraw-void@example.test');
    const { categoryId, squads } = await teamNormalCategory(headers, communityId, { squads: 2 });
    const group = (await planStages(headers, categoryId)).find((stage) => stage.type === 'GROUP')!;
    await request(app).post(`/api/v1/admin/stages/${group.id}/activate`).set(headers).send({}).expect(200);
    const tie = ((await request(app).get('/api/v1/admin/matches').query({ categoryId }).set(headers)).body.data as MatchRow[])[0]!;
    const home = squads.find((squad) => squad.id === tie.homeTeamId)!;
    const away = squads.find((squad) => squad.id === tie.awayTeamId)!;
    const rubbers = await rubbersOf(headers, tie.id);
    await lineUpDistinct(headers, rubbers, home, away);
    await playRubber(headers, rubbers[0]!.id, 'AWAY');

    const response = await request(app).post(`/api/v1/admin/teams/${away.id}/withdraw`).set(headers).send({ reason: 'Skuad mengundurkan diri', groupResults: 'VOID' });
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body.data).toMatchObject({ matchesVoided: [tie.id], matchesToWalkover: [] });
    // No walkover and no winner: the tie never happened, and neither did the rubber already played.
    expect(await matchOf(headers, tie.id)).toMatchObject({ status: 'CANCELLED', resultType: null, winnerTeamId: null, homeRubbersWon: 0, awayRubbersWon: 0 });
    expect((await rubbersOf(headers, tie.id)).map((rubber) => rubber.status)).toEqual(['CANCELLED', 'CANCELLED', 'CANCELLED']);
    const rows = (await request(app).get(`/api/v1/admin/categories/${categoryId}/standings`).set(headers)).body.data.tables[0].rows as Array<{ teamId: string; wins: number; played: number; setsWon: number }>;
    expect(rows.find((row) => row.teamId === home.id)).toMatchObject({ played: 0, wins: 0, setsWon: 0 });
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
    // A court's queue lists the tie's rubbers still to play there, never the tie itself.
    const { tournamentId } = (await connection.db.select({ tournamentId: matches.tournamentId }).from(matches).where(eq(matches.id, tie.id)))[0]!;
    const courtId = randomUUID();
    await connection.db.insert(courts).values({ id: courtId, tournamentId, name: 'Court 1' });
    await request(app).patch(`/api/v1/admin/matches/${tie.id}/schedule`).set(headers).send({ courtId }).expect(200);
    const queue = (await request(app).get(`/api/v1/scorer/tournaments/${tournamentId}/courts/${courtId}/queue`).set(headers)).body.data as Array<{ kind: string }>;
    expect(queue).toHaveLength(2); // the rubber already played has left the queue
    expect(queue.every((match) => match.kind === 'RUBBER')).toBe(true);
    void userId;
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
    await grantMembership(community.id, scorer.id, 'MEMBER');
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
    await grantMembership(community.id, scorer.id, 'MEMBER');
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
    await grantMembership(community.id, scorer.id, 'MEMBER');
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

  it('forbids someone outside the organising community from scoring, and leaves the match unchanged', async () => {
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

  it('syncs a court phone\'s live score safely: repeats are one change, and an organiser correction wins', async () => {
    const owner = await seedMember('OWNER', 'court-sync@example.test');
    const { token } = await login(owner.email, owner.password);
    const tournamentId = randomUUID();
    const categoryId = randomUUID();
    const stageId = randomUUID();
    const groupId = randomUUID();
    const homeTeamId = randomUUID();
    const awayTeamId = randomUUID();
    const matchId = randomUUID();
    await connection.db.insert(tournaments).values({ id: tournamentId, communityId: owner.communityId, slug: 'court-sync', name: 'Court Sync', drawSeed: 1 });
    await connection.db.insert(tournamentCategories).values({ id: categoryId, tournamentId, name: 'Singles', code: 'S', discipline: 'SINGLES', format: 'GROUP_KNOCKOUT' });
    await connection.db.insert(teams).values([{ id: homeTeamId, categoryId, displayName: 'Home' }, { id: awayTeamId, categoryId, displayName: 'Away' }]);
    await connection.db.insert(stages).values({ id: stageId, categoryId, sequence: 1, name: 'Groups', type: 'GROUP' });
    await connection.db.insert(groups).values({ id: groupId, stageId, categoryId, name: 'A', displayOrder: 0 });
    await connection.db.insert(matches).values({ id: matchId, tournamentId, categoryId, stageId, groupId, roundNumber: 1, roundLabel: 'Round 1', matchNumber: 1, homeTeamId, awayTeamId, scoringRulesSnapshot: { ...DEFAULT_EXAMPLE_CONFIGURATION.scoring, bestOf: 1 } });
    const phone = { ...bearer(token), 'X-Scorer-Device': 'court-phone-1' };
    const sync = (home: number, away: number, previousHome: number, previousAway: number, serviceState?: { side: 'HOME' | 'AWAY'; playerIndex: number; homeRight: number; awayRight: number }) => request(app)
      .put(`/api/v1/scorer/matches/${matchId}/sets/1/score`).set(phone)
      .send({ homeScore: home, awayScore: away, previousHomeScore: previousHome, previousAwayScore: previousAway, ...(serviceState ? { serviceState } : {}) });

    await request(app).post(`/api/v1/scorer/matches/${matchId}/start`).set(phone).send({}).expect(200);
    await request(app).post(`/api/v1/scorer/matches/${matchId}/sets`).set(phone).send({ setNumber: 1 }).expect(200);

    const opening = { side: 'HOME' as const, playerIndex: 0, homeRight: 0, awayRight: 0 };
    const service = () => request(app).put(`/api/v1/scorer/matches/${matchId}/sets/1/service`).set(phone)
      .send({ serviceState: opening, previousHomeScore: 0, previousAwayScore: 0 });
    const picked = await service().expect(200);
    expect(picked.body.data.sets[0].serviceState).toEqual(opening);
    const repeated = await service().expect(200);
    expect(repeated.body.data.revision).toBe(picked.body.data.revision);
    // A start replayed after a lost response is answered, not refused.
    await request(app).post(`/api/v1/scorer/matches/${matchId}/sets`).set(phone).send({ setNumber: 1 }).expect(200);

    // Several taps sent as one score; the same score again changes nothing.
    const first = await sync(5, 3, 0, 0, { ...opening, side: 'AWAY' });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.data.sets[0].serviceState).toMatchObject({ side: 'AWAY' });
    expect((await request(app).get(`/api/v1/admin/matches/${matchId}`).set(bearer(token)).expect(200)).body.data.sets[0].serviceState).toMatchObject({ side: 'AWAY' });
    const revision = first.body.data.revision as number;
    const staleService = await service();
    expect(staleService.status).toBe(409);
    expect(staleService.body.error.code).toBe('SCORE_CONFLICT');
    const replay = await sync(5, 3, 0, 0);
    expect(replay.status).toBe(200);
    expect(replay.body.data.revision).toBe(revision);

    // The organiser corrects the score while the phone is offline: the phone's next
    // score, built on 5-3, is refused and the server's 6-3 stands.
    await request(app).patch(`/api/v1/scorer/matches/${matchId}/sets/1`).set(bearer(token)).send({ homeScore: 6, awayScore: 3 }).expect(200);
    const conflict = await sync(7, 3, 5, 3);
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('SCORE_CONFLICT');
    const [set] = await connection.db.select().from(matchSets).where(eq(matchSets.matchId, matchId));
    expect(set).toMatchObject({ homeScore: 6, awayScore: 3 });

    // Finishing the set ends a best-of-1 match; a replayed completion is answered too.
    await sync(21, 3, 6, 3).expect(200);
    const completed = await request(app).post(`/api/v1/scorer/matches/${matchId}/sets/1/complete`).set(phone).send({});
    expect(completed.body.data.status).toBe('COMPLETED');
    await request(app).post(`/api/v1/scorer/matches/${matchId}/sets/1/complete`).set(phone).send({}).expect(200);
  });

  it('locks a live match to the phone that started it until another phone takes it over', async () => {
    const scorer = await seedUser('court-phones@example.test');
    const { token } = await login(scorer.email, scorer.password);
    const community = await seedCommunity();
    await grantMembership(community.id, scorer.id, 'MEMBER');
    const tournamentId = randomUUID();
    const categoryId = randomUUID();
    const stageId = randomUUID();
    const groupId = randomUUID();
    const homeTeamId = randomUUID();
    const awayTeamId = randomUUID();
    const matchId = randomUUID();
    await connection.db.insert(tournaments).values({ id: tournamentId, communityId: community.id, slug: 'device-lock', name: 'Device Lock', drawSeed: 1 });
    await connection.db.insert(tournamentCategories).values({ id: categoryId, tournamentId, name: 'Singles', code: 'S', discipline: 'SINGLES', format: 'GROUP_KNOCKOUT' });
    await connection.db.insert(teams).values([{ id: homeTeamId, categoryId, displayName: 'Home' }, { id: awayTeamId, categoryId, displayName: 'Away' }]);
    await connection.db.insert(stages).values({ id: stageId, categoryId, sequence: 1, name: 'Groups', type: 'GROUP' });
    await connection.db.insert(groups).values({ id: groupId, stageId, categoryId, name: 'A', displayOrder: 0 });
    await connection.db.insert(matches).values({ id: matchId, tournamentId, categoryId, stageId, groupId, roundNumber: 1, roundLabel: 'Round 1', matchNumber: 1, homeTeamId, awayTeamId, scoringRulesSnapshot: DEFAULT_EXAMPLE_CONFIGURATION.scoring });
    const phoneA = { ...bearer(token), 'X-Scorer-Device': 'phone-aaaaaaaa' };
    const phoneB = { ...bearer(token), 'X-Scorer-Device': 'phone-bbbbbbbb' };

    const started = await request(app).post(`/api/v1/scorer/matches/${matchId}/start`).set(phoneA).send({ expectedRevision: 0 });
    expect(started.status).toBe(200);
    expect(started.body.data.scorerDeviceId).toBe('phone-aaaaaaaa');

    const blocked = await request(app).post(`/api/v1/scorer/matches/${matchId}/sets/1/point`).set(phoneB).send({ team: 'HOME', expectedRevision: 1 });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('MATCH_LOCKED_BY_DEVICE');

    const claimed = await request(app).post(`/api/v1/scorer/matches/${matchId}/claim`).set(phoneB).send({});
    expect(claimed.body.data.scorerDeviceId).toBe('phone-bbbbbbbb');
    await request(app).post(`/api/v1/scorer/matches/${matchId}/sets/1/point`).set(phoneB).send({ team: 'HOME', expectedRevision: 1 }).expect(200);
    const evicted = await request(app).post(`/api/v1/scorer/matches/${matchId}/sets/1/point`).set(phoneA).send({ team: 'HOME', expectedRevision: 2 });
    expect(evicted.body.error.code).toBe('MATCH_LOCKED_BY_DEVICE');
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
    await grantMembership(community.id, scorer.id, 'MEMBER');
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
    await grantMembership(community.id, scorer.id, 'MEMBER');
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

  it('refuses a second registration for a player already registered in the category, by name', async () => {
    const owner = await organiser('one-place@example.test');
    const [a, b, c] = await Promise.all(['Ana Lestari', 'Bima Sakti', 'Citra Dewi'].map(async (fullName) => (await createPlayer(owner, { fullName })).body.data.id as string));
    const categoryId = await categoryFor(owner, 'DOUBLES');
    const first = await request(app).post(`/api/v1/admin/categories/${categoryId}/registrations`).set(owner.headers).send({ playerOneId: a, playerTwoId: b });
    expect(first.status, JSON.stringify(first.body)).toBe(201);

    const again = await request(app).post(`/api/v1/admin/categories/${categoryId}/registrations`).set(owner.headers).send({ playerOneId: c, playerTwoId: b });
    expect(again.status).toBe(409);
    expect(again.body.error).toMatchObject({ code: 'PLAYER_ALREADY_REGISTERED', message: expect.stringContaining('Bima Sakti') });

    // A rejected registration frees its players again.
    await request(app).post(`/api/v1/admin/registrations/${first.body.data.id as string}/reject`).set({ ...owner.headers, 'Idempotency-Key': randomUUID() }).send({ reason: 'Salah pasangan' }).expect(200);
    await request(app).post(`/api/v1/admin/categories/${categoryId}/registrations`).set(owner.headers).send({ playerOneId: c, playerTwoId: b }).expect(201);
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

  it('carries a name corrected in TMS into the tournament, also after the draw, but keeps a team name typed by hand', async () => {
    const fixture = event();
    const tms = fakeTms([fixture]);
    const { call } = await organiserWith(tms.client);
    const first = (await call('sync')).body.data;
    const gradeBId = first.categories[0].categoryId as string;
    const gradeCId = first.categories[1].categoryId as string;
    // Grade C is drawn: its pairs are frozen, but a spelling fix must still come through.
    await connection.db.update(tournamentCategories).set({ status: 'GROUP_STAGE' }).where(eq(tournamentCategories.id, gradeCId));
    // An organiser renamed one Grade B team by hand.
    await connection.db.update(teams).set({ displayName: 'Duo Happy' }).where(and(eq(teams.categoryId, gradeBId), eq(teams.displayName, 'Wira / Ezra')));

    // In TMS: two spelling fixes and one partner on the hand-named team.
    const people = (index: number) => (fixture.registrations[index] as { players: { name: string }[] }).players;
    people(0)[1]!.name = 'Gung Yoga Pratama';
    people(2)[0]!.name = 'Ferdinand';
    people(1)[1]!.name = 'Ezra Putri';

    const preview = await call('preview');
    expect(preview.body.data.categories[0].differences).toEqual(expect.arrayContaining([expect.stringContaining('Tamzil / Gung Yoga → Tamzil / Gung Yoga Pratama')]));
    expect((await connection.db.select().from(teams).where(eq(teams.categoryId, gradeBId))).map((team) => team.displayName).sort()).toEqual(['Duo Happy', 'Tamzil / Gung Yoga']);

    const synced = await call('sync');
    expect(synced.status, JSON.stringify(synced.body)).toBe(200);
    const names = async (categoryId: string) => (await connection.db.select().from(teams).where(eq(teams.categoryId, categoryId))).map((team) => team.displayName).sort();
    expect(await names(gradeBId)).toEqual(['Duo Happy', 'Tamzil / Gung Yoga Pratama']);
    expect(await names(gradeCId)).toEqual(['Ferdinand / Azrul']);
    expect(synced.body.data.categories[0].differences).toEqual(expect.arrayContaining([expect.stringContaining('nama tim "Duo Happy" diatur manual')]));
    // The players' own names on the team and the registration follow too.
    const members = await connection.db.select({ snapshot: teamMembers.snapshot }).from(teamMembers).where(eq(teamMembers.categoryId, gradeBId));
    expect(members.map((member) => (member.snapshot as { fullName: string }).fullName).sort()).toEqual(['Ezra Putri', 'Gung Yoga Pratama', 'Tamzil', 'Wira']);
    const regs = await registrationsOf(gradeCId);
    expect((regs[0]!.playerOneSnapshot as { fullName: string }).fullName).toBe('Ferdinand');

    // Nothing left to change: a second sync reports no rename.
    const again = await call('sync');
    expect(JSON.stringify(again.body.data.categories)).not.toContain('Nama diperbarui');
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

  it('keeps, and explains, a swapped pair whose team an imported schedule still names, instead of failing the whole preview', async () => {
    const fixture = event();
    fixture.registrations.push(registration(8, GRADE_B, [player(120, 'Bayu', 'player_1'), player(121, 'Dewa', 'player_2')]));
    const tms = fakeTms([fixture]);
    const { call } = await organiserWith(tms.client);
    const plan = (await call('sync')).body.data;
    const categoryId = plan.categories[0].categoryId as string;
    const categoryTeams = await connection.db.select().from(teams).where(eq(teams.categoryId, categoryId));
    const tamzil = categoryTeams.find((team) => team.displayName === 'Tamzil / Gung Yoga')!;
    const bayu = categoryTeams.find((team) => team.displayName === 'Bayu / Dewa')!;
    // An order of play was imported for the category: Tamzil/Gung Yoga is scheduled.
    const stageId = randomUUID();
    await connection.db.insert(stages).values({ id: stageId, categoryId, sequence: 1, name: 'Jadwal impor', type: 'GROUP' });
    await connection.db.insert(matches).values({ id: randomUUID(), tournamentId: plan.tournamentId, categoryId, stageId, roundNumber: 1, roundLabel: 'Grup 12 · Putaran 1', matchNumber: 2, homeTeamId: tamzil.id, awayTeamId: bayu.id, externalRef: 'GRADE B - Group 12#2', scoringRulesSnapshot: DEFAULT_EXAMPLE_CONFIGURATION.scoring });

    (fixture.registrations[0] as { players: unknown[] }).players = [player(101, 'Tamzil', 'player_1'), player(120, 'Bayu', 'player_2')];
    (fixture.registrations[5] as { players: unknown[] }).players = [player(102, 'Gung Yoga', 'player_1'), player(121, 'Dewa', 'player_2')];
    const preview = await call('preview');
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body.data.categories[0].differences.join(' ')).toContain('masih ada di 1 partai jadwal (GRADE B - Group 12 #2)');
    const synced = await call('sync');
    expect(synced.status, JSON.stringify(synced.body)).toBe(200);
    // Both scheduled teams are kept; nothing was deleted under the schedule.
    const after = (await connection.db.select().from(teams).where(eq(teams.categoryId, categoryId))).map((team) => team.id);
    expect(after).toEqual(expect.arrayContaining([tamzil.id, bayu.id]));
  });

  it('puts a replaced partner into the same team while it is scheduled and has finished no match, keeping its matches', async () => {
    const fixture = event();
    fixture.registrations.push(registration(8, GRADE_B, [player(120, 'Bayu', 'player_1'), player(121, 'Dewa', 'player_2')]));
    const tms = fakeTms([fixture]);
    const { call } = await organiserWith(tms.client);
    const plan = (await call('sync')).body.data;
    const categoryId = plan.categories[0].categoryId as string;
    const tamzil = (await connection.db.select().from(teams).where(eq(teams.categoryId, categoryId))).find((team) => team.displayName === 'Tamzil / Gung Yoga')!;
    const bayu = (await connection.db.select().from(teams).where(eq(teams.categoryId, categoryId))).find((team) => team.displayName === 'Bayu / Dewa')!;
    const stageId = randomUUID();
    const matchId = randomUUID();
    await connection.db.insert(stages).values({ id: stageId, categoryId, sequence: 1, name: 'Jadwal impor', type: 'GROUP' });
    await connection.db.insert(matches).values({ id: matchId, tournamentId: plan.tournamentId, categoryId, stageId, roundNumber: 1, roundLabel: 'Grup 8 · Putaran 1', matchNumber: 2, homeTeamId: tamzil.id, awayTeamId: bayu.id, externalRef: 'GRADE B - Group 8#2', scoringRulesSnapshot: DEFAULT_EXAMPLE_CONFIGURATION.scoring });

    // Gung Yoga is replaced by a new player in TMS.
    (fixture.registrations[0] as { players: unknown[] }).players = [player(101, 'Tamzil', 'player_1'), player(130, 'Vivi Novianti', 'player_2')];
    const preview = await call('preview');
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body.data.categories[0].differences.join(' ')).toContain('Pemain diganti di TMS: sekarang Tamzil / Vivi Novianti — tim dan jadwalnya tetap.');
    expect(preview.body.data.skipped.map((entry: { registrationId: number }) => entry.registrationId)).not.toContain(1);
    // The preview wrote nothing.
    expect((await connection.db.select().from(teams).where(eq(teams.id, tamzil.id)))[0]!.displayName).toBe('Tamzil / Gung Yoga');

    expect((await call('sync')).status).toBe(200);
    const [team] = await connection.db.select().from(teams).where(eq(teams.id, tamzil.id));
    expect(team).toMatchObject({ id: tamzil.id, displayName: 'Tamzil / Vivi Novianti', status: 'ACTIVE' });
    const memberNames = (await connection.db.select({ name: players.fullName }).from(teamMembers).innerJoin(players, eq(players.id, teamMembers.playerId)).where(eq(teamMembers.teamId, tamzil.id))).map((row) => row.name).sort();
    expect(memberNames).toEqual(['Tamzil', 'Vivi Novianti']);
    // The scheduled match is untouched and now shows the new pair through the same team.
    expect((await connection.db.select().from(matches).where(eq(matches.id, matchId)))[0]).toMatchObject({ homeTeamId: tamzil.id, awayTeamId: bayu.id });
    // No second team: the registration itself carries the new players.
    expect((await connection.db.select().from(teams).where(eq(teams.categoryId, categoryId))).filter((row) => row.displayName.includes('Tamzil'))).toHaveLength(1);
    // A second sync finds nothing more to do.
    const again = (await call('sync')).body.data.categories[0];
    expect(again.differences.join(' ')).not.toContain('Pemain diganti');

    // A match being played now goes on: the new partner (usually already on court) is
    // put in while it runs, and the match keeps its score.
    await connection.db.update(matches).set({ status: 'IN_PROGRESS', startedAt: new Date().toISOString(), homeSetsWon: 1 }).where(eq(matches.id, matchId));
    (fixture.registrations[0] as { players: unknown[] }).players = [player(101, 'Tamzil', 'player_1'), player(131, 'Ari', 'player_2')];
    expect((await call('sync')).body.data.categories[0].differences.join(' ')).toContain('sekarang Tamzil / Ari — tim dan jadwalnya tetap.');
    expect((await connection.db.select().from(matches).where(eq(matches.id, matchId)))[0]).toMatchObject({ status: 'IN_PROGRESS', homeSetsWon: 1, homeTeamId: tamzil.id });

    // Once the team has finished a match, a later change is not applied in place.
    await connection.db.update(matches).set({ status: 'COMPLETED', resultType: 'NORMAL', winnerTeamId: tamzil.id, completedAt: new Date(Date.now() + 1_000).toISOString() }).where(eq(matches.id, matchId));
    (fixture.registrations[0] as { players: unknown[] }).players = [player(101, 'Tamzil', 'player_1'), player(132, 'Komang', 'player_2')];
    const late = (await call('preview')).body.data.categories[0];
    expect(late.differences.join(' ')).not.toContain('sekarang Tamzil / Komang — tim dan jadwalnya tetap');
    expect(late.differences.join(' ')).toContain('tidak dibatalkan karena timnya masih ada di 1 partai jadwal');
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
    return { token, tournamentId, categoryId, matchIds, courts: { open, other, closed }, schedule };
  }

  it('previews a tournament-wide plan without writing, then saves it with no court or team clash', async () => {
    const { token, tournamentId, categoryId, matchIds, courts: court } = await scheduleFixture();
    const body = { categoryIds: [categoryId], courtIds: [court.open, court.other], sessions: [{ startAt: '2026-11-04T02:00:00.000Z', endAt: '2026-11-04T14:00:00.000Z' }], matchDurationMinutes: 40, bufferMinutes: 5, restSlots: 0 };

    const preview = await request(app).post(`/api/v1/admin/tournaments/${tournamentId}/schedule/auto/preview`).set(bearer(token)).send(body);
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body.data.saved).toBe(false);
    expect(preview.body.data.assignments).toHaveLength(4);
    expect((await connection.db.select().from(matches).where(inArray(matches.id, matchIds))).every((row) => row.scheduledAt === null)).toBe(true);

    const saved = await request(app).post(`/api/v1/admin/tournaments/${tournamentId}/schedule/auto`).set({ ...bearer(token), 'Idempotency-Key': `auto-${tournamentId}` }).send(body);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const rows = await connection.db.select().from(matches).where(inArray(matches.id, matchIds)).orderBy(asc(matches.matchNumber));
    // Two courts, 45-minute slots: matches 1 and 2 first; match 4 shares a team with match 1, so it waits.
    expect(rows.map((row) => [row.courtId, row.scheduledAt && new Date(row.scheduledAt).toISOString()])).toEqual([
      [court.open, '2026-11-04T02:00:00.000Z'],
      [court.other, '2026-11-04T02:00:00.000Z'],
      [court.open, '2026-11-04T02:45:00.000Z'],
      [court.other, '2026-11-04T02:45:00.000Z'],
    ]);
    // The tournament now measures clashes by the planned match length.
    expect((await connection.db.select().from(tournaments).where(eq(tournaments.id, tournamentId)))[0]?.matchDurationMinutes).toBe(40);
  });

  it('names a category that no playing day takes', async () => {
    const { token, tournamentId, categoryId, courts: court } = await scheduleFixture();
    const refused = await request(app).post(`/api/v1/admin/tournaments/${tournamentId}/schedule/auto/preview`).set(bearer(token)).send({
      categoryIds: [categoryId], courtIds: [court.open], matchDurationMinutes: 30,
      sessions: [{ startAt: '2026-11-04T02:00:00.000Z', endAt: '2026-11-04T14:00:00.000Z', categoryIds: [randomUUID()] }],
    });
    expect(refused.status).toBe(400);
    expect(refused.body.error.message).toContain('Kategori Singles belum dipasang di hari main mana pun');
  });

  it('refuses categories and courts from another tournament', async () => {
    const first = await scheduleFixture();
    const second = await scheduleFixture();
    const foreign = await request(app).post(`/api/v1/admin/tournaments/${first.tournamentId}/schedule/auto/preview`).set(bearer(first.token))
      .send({ categoryIds: [first.categoryId], courtIds: [second.courts.open], sessions: [{ startAt: '2026-11-04T02:00:00.000Z', endAt: '2026-11-04T14:00:00.000Z' }], matchDurationMinutes: 30 });
    expect(foreign.status).toBe(404);
  });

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
  it('records a walkover at the match desk for a relay', async () => {
    const f = await relayFixture(); const [row] = await fixtures(f);
    const match = await details(f.auth, row!.id);
    await request(app).post(`/api/v1/admin/matches/${match.id}/walkover`).set(f.auth).send({ walkoverAgainstTeamId: match.homeTeamId, expectedRevision: match.revision }).expect(200);
    expect(await details(f.auth, match.id)).toMatchObject({ status: 'COMPLETED', resultType: 'WALKOVER', winnerTeamId: match.awayTeamId });
  });

  it('shows the running segment\'s points on the match desk', async () => {
    const f = await relayFixture(); const [row] = await fixtures(f);
    const court = await f.send(`tournaments/${f.tournamentId}/courts`, { name: 'Lapangan 1' });
    await f.send(`matches/${row!.id}/call`, { courtId: court.id });
    let match = await details(f.auth, row!.id);
    match = await play(f.auth, match, lineup(match));
    await play(f.auth, match, { type: 'POINT', side: 'HOME' });
    const desk = await request(app).get(`/api/v1/admin/tournaments/${f.tournamentId}/call-desk`).set(f.auth).expect(200);
    expect(desk.body.data.courts[0].playing.relay).toMatchObject({ homeScore: 1, awayScore: 0, activeSegment: 1, checkpoint: 2 });
  });

  it('plays a singles segment and a mixed one, checked against the players\' profiles', async () => {
    const f = await relayFixture();
    const update = (body: object) => request(app).patch(`/api/v1/admin/categories/${f.categoryId}`).set(f.auth).send(body);
    await update({ relaySegments: [{ discipline: 'SINGLES' }] }).expect(422);
    const relaySegments = [{ discipline: 'SINGLES', gender: 'MALE' }, { discipline: 'DOUBLES', gender: 'MIXED' }];
    expect((await update({ relaySegments }).expect(200)).body.data.relaySegments).toEqual(relaySegments);
    const [row] = await fixtures(f);
    let match = await details(f.auth, row!.id);
    expect(match.relay!.state.configuration.segments).toEqual(relaySegments);
    for (const roster of [match.relay!.rosters.home, match.relay!.rosters.away]) {
      for (const [index, gender] of (['MALE', 'FEMALE'] as const).entries()) {
        await request(app).put(`/api/v1/admin/communities/${f.owner.communityId}/player-profiles/${roster[index]!.id}`).set(f.auth).send({ gender }).expect(200);
      }
    }
    match = await details(f.auth, row!.id);
    const { home, away } = match.relay!.rosters;
    expect(home.map((player) => player.gender ?? null)).toEqual(['MALE', 'FEMALE', null]);
    // Never to the public.
    const shown = await request(app).get(`/api/v1/public/matches/${match.id}`).expect(200);
    expect(JSON.stringify(shown.body.data.relay.rosters)).not.toContain('gender');
    expect((await command(f.auth, match, lineup(match))).status).toBe(422);
    expect((await command(f.auth, match, { type: 'START_SEGMENT', homeLineup: [home[1]!.id], awayLineup: [away[0]!.id] })).status).toBe(422);
    match = await play(f.auth, match, { type: 'START_SEGMENT', homeLineup: [home[0]!.id], awayLineup: [away[0]!.id] });
    match = await play(f.auth, match, { type: 'POINT', side: 'HOME' });
    match = await play(f.auth, match, { type: 'POINT', side: 'HOME' });
    expect(match.relay).toMatchObject({ activeSegment: 2, canStartSegment: true });
    match = await play(f.auth, match, lineup(match));
    expect(match.relay!.state.segments.map((segment) => segment.homeLineup.length)).toEqual([1, 2]);
  });
  it('plays three a side as the last segment, needs a squad of three, and shows each player\'s level', async () => {
    const f = await relayFixture();
    const update = (body: object) => request(app).patch(`/api/v1/admin/categories/${f.categoryId}`).set(f.auth).send(body);
    const relaySegments = [{ discipline: 'DOUBLES' }, { discipline: 'TRIPLES' }];
    // The squad has to be able to field three, whichever of the two is changed first.
    await update({ rosterSize: 2, relaySegments }).expect(422);
    await update({ relaySegments, rosterSize: 2 }).expect(422);
    expect((await update({ relaySegments }).expect(200)).body.data.relaySegments).toEqual(relaySegments);
    await update({ rosterSize: 2 }).expect(422);
    // Never as a category's own discipline or a tie's rubber.
    await request(app).post(`/api/v1/admin/tournaments/${f.tournamentId}/categories`).set(f.auth).send({ name: 'Tiga', code: 'TGA', discipline: 'TRIPLES' }).expect(400);
    const [row] = await fixtures(f);
    let match = await details(f.auth, row!.id);
    expect(match.relay!.state.configuration.segments).toEqual(relaySegments);
    const levels = ['B', 'C', 'D'];
    for (const roster of [match.relay!.rosters.home, match.relay!.rosters.away]) {
      for (const [index, player] of roster.entries()) await connection.db.update(players).set({ gradeLabel: levels[index]! }).where(eq(players.id, player.id));
    }
    match = await details(f.auth, row!.id);
    expect(match.relay!.rosters.home.map((player) => player.gradeLabel)).toEqual(['B', 'C', 'D']);
    // The level is not private: the public scoreboard shows it as well.
    const shown = await request(app).get(`/api/v1/public/matches/${match.id}`).expect(200);
    expect(shown.body.data.relay.rosters.away.map((player: { gradeLabel: string }) => player.gradeLabel)).toEqual(['B', 'C', 'D']);
    match = await play(f.auth, match, lineup(match));
    match = await play(f.auth, match, { type: 'CORRECT_SCORE', segmentNumber: 1, homeScore: 2, awayScore: 1 });
    expect(match.relay).toMatchObject({ activeSegment: 2, canStartSegment: true });
    const { home, away } = match.relay!.rosters;
    // A pair will not do for three a side.
    expect((await command(f.auth, match, lineup(match))).status).toBe(422);
    match = await play(f.auth, match, { type: 'START_SEGMENT', homeLineup: home.map((player) => player.id), awayLineup: away.map((player) => player.id) });
    expect(match.relay!.state.segments.map((segment) => segment.homeLineup.length)).toEqual([2, 3]);
    match = await play(f.auth, match, { type: 'CORRECT_SCORE', segmentNumber: 2, homeScore: 4, awayScore: 3 });
    expect(match.relay).toMatchObject({ homeScore: 4, awayScore: 3, state: { status: 'COMPLETED', winner: 'HOME' } });
  });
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
  it('serializes stale writes and prevents cross-tenant access, with no per-match assignment needed', async () => {
    const f = await relayFixture(); const [row] = await fixtures(f); let match = await details(f.auth, row!.id);
    const stranger = await seedMember('OWNER', 'stranger@example.test'); const denied = bearer((await login(stranger.email, stranger.password)).token);
    await request(app).post(`/api/v1/admin/matches/${match.id}/relay`).set(denied).send({ expectedRevision: 0, command: lineup(match) }).expect(403);
    expect((await command(denied, match, lineup(match))).status).toBe(403);
    // Any member of the organising community scores — the shared court-phone account.
    const scorer = await seedUser('scorer@example.test'); await grantMembership(f.owner.communityId, scorer.id, 'MEMBER');
    const scoringAuth = bearer((await login(scorer.email, scorer.password)).token);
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
    // Erasing the result takes the segments and the finalist with it.
    await request(app).post(`/api/v1/admin/matches/${match.id}/reset-result`).set({ ...f.auth, 'Idempotency-Key': randomUUID() }).send({ reason: 'test' }).expect(200);
    expect((await details(f.auth, match.id)).relay).toMatchObject({ homeScore: 0, awayScore: 0, state: { status: 'READY', segments: [] } });
    const emptied = await details(f.auth, final.id);
    expect([emptied.homeTeamId, emptied.awayTeamId]).not.toContain(match.homeTeamId);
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

describe('withdrawal and group results', () => {
  /** One group of four teams (top two advance), drawn and active. */
  async function activeGroupOfFour(slug: string) {
    const admin = await seedMember('ADMIN', `${slug}@example.test`);
    const headers = bearer((await login(admin.email, admin.password)).token);
    const tournament = await request(app).post('/api/v1/admin/tournaments').set(headers).send({ name: slug, slug, communityId: admin.communityId });
    const tournamentId = tournament.body.data.id as string;
    const base = twoTeamConfiguration();
    const configuration = {
      ...base,
      groupStage: { ...base.groupStage, teamsPerGroup: 4 },
      qualification: { ...base.qualification, topNPerGroup: 2 },
    };
    const category = await request(app).post(`/api/v1/admin/tournaments/${tournamentId}/categories`).set(headers).send({ name: 'Open', code: 'O', discipline: 'SINGLES', format: 'GROUP_KNOCKOUT', minTeams: 4, configuration });
    expect(category.status, JSON.stringify(category.body)).toBe(201);
    const categoryId = category.body.data.id as string;
    const teamIds: [string, string, string, string] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await connection.db.insert(teams).values(teamIds.map((id, index) => ({ id, categoryId, displayName: `Tim ${index + 1}` })));
    const plan = await request(app).post(`/api/v1/admin/categories/${categoryId}/stages`).set({ ...headers, 'Idempotency-Key': randomUUID() }).send({});
    const groupStage = (plan.body.data as Array<{ id: string; type: string }>).find((stage) => stage.type === 'GROUP')!;
    const activated = await request(app).post(`/api/v1/admin/stages/${groupStage.id}/activate`).set({ ...headers, 'Idempotency-Key': randomUUID() }).send({ drawSeed: 7 });
    expect(activated.status, JSON.stringify(activated.body)).toBe(200);

    type Fixture = { id: string; homeTeamId: string; awayTeamId: string; status: string; winnerTeamId: string | null; resultType: string | null };
    const fixtures = async () => (await request(app).get('/api/v1/admin/matches').query({ categoryId }).set(headers)).body.data as Fixture[];
    const between = async (a: string, b: string) =>
      (await fixtures()).find((match) => (match.homeTeamId === a && match.awayTeamId === b) || (match.homeTeamId === b && match.awayTeamId === a))!;
    /** Records a finished match straight in the database: scoring itself is covered elsewhere. */
    const finish = async (a: string, b: string, winnerTeamId: string) => {
      await connection.db.update(matches).set({ status: 'COMPLETED', resultType: 'NORMAL', winnerTeamId, homeSetsWon: 2, awaySetsWon: 0, completedAt: new Date().toISOString() }).where(eq(matches.id, (await between(a, b)).id));
    };
    const rows = async () => (await request(app).get(`/api/v1/admin/categories/${categoryId}/standings`).set(headers)).body.data.tables[0].rows as Array<{ teamId: string; rank: number; played: number; wins: number; teamStatus: string }>;
    const withdraw = (teamId: string, body: Record<string, unknown> = {}) =>
      request(app).post(`/api/v1/admin/teams/${teamId}/withdraw`).set(headers).send({ reason: 'Cedera, tidak bisa lanjut', ...body });
    return { headers, categoryId, tournamentId, groupStageId: groupStage.id, teamIds, fixtures, between, finish, rows, withdraw };
  }

  it('keeps played results by default: the leaver stays in the table with what they played', async () => {
    const { teamIds: [a, b, c, d], finish, rows, withdraw } = await activeGroupOfFour('withdraw-keep');
    await finish(a, d, a);
    const response = await withdraw(d);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body.data.matchesVoided).toEqual([]);
    expect(response.body.data.matchesToWalkover).toHaveLength(2); // d's two unplayed matches
    const table = await rows();
    // a keeps the win over d; b and c are each awarded a walkover against d.
    expect([a, b, c].map((id) => table.find((row) => row.teamId === id)!.wins)).toEqual([1, 1, 1]);
    expect(table.find((row) => row.teamId === d)).toMatchObject({ played: 3, wins: 0, teamStatus: 'WITHDRAWN' });
  });

  it('removes every group result of the leaver when asked to, as BWF does', async () => {
    const { teamIds: [a, b, c, d], tournamentId, fixtures, finish, rows, withdraw, headers } = await activeGroupOfFour('withdraw-void');
    await finish(a, d, d); // the leaver beat a before leaving
    await finish(a, b, a);
    await finish(b, c, b);

    const response = await withdraw(d, { groupResults: 'VOID' });
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body.data.matchesVoided).toHaveLength(3); // the played one and both unplayed
    expect(response.body.data.matchesToWalkover).toEqual([]);
    expect(response.body.data.warnings.map((warning: { code: string }) => warning.code)).toContain('GROUP_RESULTS_VOIDED');

    // d's win over a no longer exists, and nobody is awarded a walkover against d.
    for (const match of (await fixtures()).filter((candidate) => candidate.homeTeamId === d || candidate.awayTeamId === d)) {
      expect(match).toMatchObject({ status: 'CANCELLED', winnerTeamId: null, resultType: null });
    }
    const table = await rows();
    const row = (id: string) => table.find((entry) => entry.teamId === id)!;
    expect([row(a).wins, row(b).wins, row(c).wins]).toEqual([1, 1, 0]);
    expect([row(a).played, row(b).played, row(c).played]).toEqual([1, 2, 1]);
    expect(row(d)).toMatchObject({ played: 0, rank: 4, teamStatus: 'WITHDRAWN' });

    // The audit entry keeps what was removed.
    const audit = await request(app).get('/api/v1/admin/audit').query({ tournamentId }).set(headers);
    expect(audit.status, JSON.stringify(audit.body)).toBe(200);
    const entry = (audit.body.data as Array<{ action: string; beforeState: { voidedMatches?: Array<{ winnerTeamId: string | null }> } | null }>).find((item) => item.action === 'WITHDRAW');
    expect(entry?.beforeState?.voidedMatches).toHaveLength(3);
    expect(entry?.beforeState?.voidedMatches?.filter((match) => match.winnerTeamId === d)).toHaveLength(1);
  });

  it('lets the group finish without the leaver', async () => {
    const { groupStageId, headers, teamIds: [a, b, c, d], finish, withdraw } = await activeGroupOfFour('withdraw-complete');
    expect((await withdraw(d, { groupResults: 'VOID' })).status).toBe(200);
    await finish(a, b, a);
    await finish(a, c, a);
    await finish(b, c, b);
    const done = await request(app).post(`/api/v1/admin/stages/${groupStageId}/complete`).set({ ...headers, 'Idempotency-Key': randomUUID() }).send({});
    expect(done.status, JSON.stringify(done.body)).toBe(200);
  });

  it('refuses to remove results once the group stage is complete', async () => {
    const { groupStageId, teamIds: [a, b, c, d], finish, withdraw } = await activeGroupOfFour('withdraw-closed');
    for (const [home, away] of [[a, b], [a, c], [a, d], [b, c], [b, d], [c, d]] as const) await finish(home, away, home);
    await connection.db.update(stages).set({ status: 'COMPLETED' }).where(eq(stages.id, groupStageId));
    const refused = await withdraw(d, { groupResults: 'VOID' });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('INVALID_TEAM_STATE');
    // Nothing changed: the team is still active and its results stand.
    expect((await connection.db.select().from(teams).where(eq(teams.id, d)))[0]?.status).toBe('ACTIVE');
  });
});

describe('replacing a pair\'s players (admin "Ganti pemain")', () => {
  it('puts a new partner in the same team, keeping its matches and results, also after it played', async () => {
    const admin = await seedMember('ADMIN', `swap-${randomUUID()}@example.test`);
    const headers = bearer((await login(admin.email, admin.password)).token);
    const tournamentId = (await request(app).post('/api/v1/admin/tournaments').set(headers).send({ name: 'Swap Open', slug: `swap-${randomUUID().slice(0, 8)}`, communityId: admin.communityId })).body.data.id as string;
    const categoryId = (await request(app).post(`/api/v1/admin/tournaments/${tournamentId}/categories`).set(headers).send({ name: 'Grade E', code: 'GE', discipline: 'DOUBLES', format: 'GROUP_KNOCKOUT', configuration: DEFAULT_EXAMPLE_CONFIGURATION })).body.data.id as string;
    const player = async (fullName: string) => (await request(app).post('/api/v1/admin/players').set(headers).send({ fullName, communityId: admin.communityId })).body.data.id as string;
    const pair = async (one: string, two: string) => {
      const [first, second] = [await player(one), await player(two)];
      const registration = (await request(app).post(`/api/v1/admin/categories/${categoryId}/registrations`).set(headers).send({ playerOneId: first, playerTwoId: second })).body.data.id as string;
      const confirmed = await request(app).post(`/api/v1/admin/registrations/${registration}/confirm`).set({ ...headers, 'Idempotency-Key': randomUUID() }).send({});
      return { teamId: confirmed.body.data.teamId as string, players: [first, second], registration };
    };
    const wayan = await pair('Wayan S', 'Dwi Ajeng');
    const other = await pair('Christian Susanto', 'Marlina Darmadi');
    const vivi = await player('Vivi Novianti');

    // An imported schedule: one match finished (lost by Wayan's team), one still to play.
    const stageId = randomUUID();
    await connection.db.insert(stages).values({ id: stageId, categoryId, sequence: 1, name: 'Jadwal impor', type: 'GROUP' });
    const [played, next] = [randomUUID(), randomUUID()];
    await connection.db.insert(matches).values([
      { id: played, tournamentId, categoryId, stageId, roundNumber: 1, roundLabel: 'Grup 8 · Putaran 1', matchNumber: 2, homeTeamId: other.teamId, awayTeamId: wayan.teamId, externalRef: 'GRADE E - Group 8#2', status: 'COMPLETED', resultType: 'NORMAL', winnerTeamId: other.teamId, homeSetsWon: 1, completedAt: new Date().toISOString(), scoringRulesSnapshot: DEFAULT_EXAMPLE_CONFIGURATION.scoring },
      { id: next, tournamentId, categoryId, stageId, roundNumber: 2, roundLabel: 'Grup 8 · Putaran 2', matchNumber: 4, homeTeamId: wayan.teamId, awayTeamId: other.teamId, externalRef: 'GRADE E - Group 8#4', scoringRulesSnapshot: DEFAULT_EXAMPLE_CONFIGURATION.scoring },
    ]);
    const revisionsBefore = (await connection.db.select().from(matches).where(eq(matches.categoryId, categoryId))).map((match) => match.revision);

    const replace = (teamId: string, body: Record<string, unknown>) => request(app).post(`/api/v1/admin/teams/${teamId}/players`).set({ ...headers, 'Idempotency-Key': randomUUID() }).send(body);
    // The reason is required; the count follows the discipline; a player in another team is refused.
    expect((await replace(wayan.teamId, { playerIds: [wayan.players[0], vivi] })).status).toBe(400);
    expect((await replace(wayan.teamId, { playerIds: [vivi], reason: 'Partner diganti' })).status).toBe(400);
    const taken = await replace(wayan.teamId, { playerIds: [wayan.players[0], other.players[0]], reason: 'Partner diganti' });
    expect(taken.status, JSON.stringify(taken.body)).toBe(409);
    expect(taken.body.error.code).toBe('PLAYER_ALREADY_REGISTERED');

    const done = await replace(wayan.teamId, { playerIds: [wayan.players[0], vivi], reason: 'Vivi Novianti yang bermain sejak Group 8 #2' });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.data).toMatchObject({ id: wayan.teamId, displayName: 'Wayan S / Vivi Novianti', status: 'ACTIVE' });
    expect(done.body.data.members.map((member: { player: { fullName: string } }) => member.player.fullName)).toEqual(['Wayan S', 'Vivi Novianti']);
    // Same team: both matches, the result and the schedule are untouched, and screens are told.
    const after = await connection.db.select().from(matches).where(eq(matches.categoryId, categoryId));
    expect(after.find((match) => match.id === played)).toMatchObject({ status: 'COMPLETED', winnerTeamId: other.teamId, awayTeamId: wayan.teamId, homeSetsWon: 1 });
    expect(after.find((match) => match.id === next)).toMatchObject({ status: 'SCHEDULED', homeTeamId: wayan.teamId });
    expect(after.map((match) => match.revision)).toEqual(revisionsBefore.map((revision) => revision + 1));
    const [registration] = await connection.db.select().from(registrations).where(eq(registrations.id, wayan.registration));
    expect(registration).toMatchObject({ status: 'CONFIRMED', teamId: wayan.teamId, playerOneId: wayan.players[0], playerTwoId: vivi });
    // Dwi Ajeng is free again in this category; the change is in the log with its reason.
    expect((await connection.db.select().from(teamMembers).where(eq(teamMembers.playerId, wayan.players[1]!)))).toHaveLength(0);
    const [audit] = await connection.db.select().from(auditLog).where(and(eq(auditLog.entityId, wayan.registration), eq(auditLog.action, 'UPDATE')));
    expect(audit).toMatchObject({ reason: 'Vivi Novianti yang bermain sejak Group 8 #2', categoryId });

    // A team name typed by hand is kept.
    await request(app).patch(`/api/v1/admin/teams/${wayan.teamId}`).set(headers).send({ displayName: 'Duo Funfit' });
    const renamed = await replace(wayan.teamId, { playerIds: [wayan.players[0], wayan.players[1]], reason: 'Kembali ke pasangan semula' });
    expect(renamed.body.data).toMatchObject({ displayName: 'Duo Funfit' });
  });
});

describe('applying one category\'s scoring rules to all', () => {
  it('copies the main scoring only, keeps formats and rules per round, updates unplayed imported matches and skips running draws', async () => {
    const admin = await seedMember('ADMIN', `rules-${randomUUID()}@example.test`);
    const headers = bearer((await login(admin.email, admin.password)).token);
    const idem = () => ({ ...headers, 'Idempotency-Key': randomUUID() });
    const tournamentId = (await request(app).post('/api/v1/admin/tournaments').set(headers).send({ name: 'Rules Open', slug: `rules-${randomUUID().slice(0, 8)}`, communityId: admin.communityId, timezone: 'Asia/Makassar' })).body.data.id as string;
    const category = async (name: string, code: string, extra: Record<string, unknown> = {}) =>
      (await request(app).post(`/api/v1/admin/tournaments/${tournamentId}/categories`).set(headers).send({ name, code, discipline: 'SINGLES', ...extra })).body.data.id as string;
    const source = await category('TPA', 'TPA');
    const plain = await category('TPI', 'TPI');
    const running = await category('TRA', 'TRA', { format: 'GROUP_KNOCKOUT', configuration: DEFAULT_EXAMPLE_CONFIGURATION });
    await connection.db.insert(stages).values({ id: randomUUID(), categoryId: running, sequence: 1, name: 'Fase Grup', type: 'GROUP', status: 'ACTIVE', configSnapshot: DEFAULT_EXAMPLE_CONFIGURATION, activatedAt: new Date().toISOString() });
    // An imported schedule with a match still to play on the category without a format.
    const player = async (fullName: string) => (await request(app).post('/api/v1/admin/players').set(headers).send({ fullName, communityId: admin.communityId })).body.data.id as string;
    for (const name of ['Satu', 'Dua']) {
      const registration = (await request(app).post(`/api/v1/admin/categories/${plain}/registrations`).set(headers).send({ playerOneId: await player(name) })).body.data.id as string;
      await request(app).post(`/api/v1/admin/registrations/${registration}/confirm`).set(idem()).send({});
    }
    const oop = buildXlsx([{ name: 'Wednesday 09 Dec 2026', rows: [ORDER_OF_PLAY_HEADER, ['Wed 09/12/2026 09:00', 'TPI', '1', 'F', 'Satu', 'Dua']] }]).toString('base64');
    expect((await request(app).post(`/api/v1/admin/tournaments/${tournamentId}/schedule-import`).set(idem()).send({ fileName: 'oop.xlsx', fileBase64: oop })).status).toBe(200);

    const apply = () => request(app).post(`/api/v1/admin/categories/${source}/configuration/apply-scoring`).set(idem()).send({});
    // Nothing to copy until the source category has saved rules of its own.
    expect((await apply()).body.error.code).toBe('INVALID_CONFIGURATION');

    const scoring = { ...DEFAULT_EXAMPLE_CONFIGURATION.scoring, bestOf: 3, pointsToWin: 15, winBy: 2, maxPoints: 21, decidingSetRules: null };
    const knockout = { ...DEFAULT_EXAMPLE_CONFIGURATION.knockout, roundOverrides: [{ roundNumber: 107, pointsToWin: 21, maxPoints: 30 }] };
    expect((await request(app).put(`/api/v1/admin/categories/${source}/configuration`).set(idem()).send({ configuration: { ...DEFAULT_EXAMPLE_CONFIGURATION, scoring, knockout } })).status).toBe(200);

    const applied = await apply();
    expect(applied.status, JSON.stringify(applied.body)).toBe(200);
    expect(applied.body.data).toEqual({ updated: ['TPI'], unchanged: [], skipped: [{ name: 'TRA', reason: expect.stringContaining('sudah berjalan') }] });
    const target = (await request(app).get(`/api/v1/admin/categories/${plain}/configuration`).set(headers)).body.data;
    expect(target.scoring).toMatchObject({ pointsToWin: 15, maxPoints: 21 });
    // The source's rule for round 107 is not copied: round numbers differ between categories.
    expect(target.knockout.roundOverrides).toEqual([]);
    expect((await connection.db.select().from(tournamentCategories).where(eq(tournamentCategories.id, plain)))[0]).toMatchObject({ formatChosen: false });
    // The unplayed imported match (a final) plays by the copied main scoring.
    const imported = (await connection.db.select().from(matches).where(eq(matches.categoryId, plain)))[0]!;
    expect(imported.scoringRulesSnapshot).toMatchObject({ pointsToWin: 15, maxPoints: 21 });
    expect((await apply()).body.data).toMatchObject({ updated: [], unchanged: ['TPI'] });
  });
});

describe('participant import (PBSI drawing)', () => {
  const HEADER = ['No.', 'Name', 'Gender', 'DOB', 'Points', 'Member ID', 'Club', 'seed'];
  const drawing = (gdp: (string | number | null)[][]) => buildXlsx([
    {
      name: 'TPA - Main Draw',
      rows: [
        HEADER,
        [1, 'I Gede Arvino Gamaliel Putra', 'M', '08/11/2012', 296, 312000001, 'ANUGERAH, DENPASAR', 2],
        [2, 'Komang Darmawan', 'M', '03/01/2012', 0, 312000002, 'Candra Kirana', null],
        [3, 'Elvan Mahika Pesona Pay', 'm', '03/25/2013', 216, 313000001, 'CHAMPION BALI JAYA', 1],
      ],
    },
    { name: 'GDP', rows: [['No', 'Name', 'Gender', 'Club', 'seed'], ...gdp] },
  ]).toString('base64');
  const GDP = [
    [1, 'Marcello Risal', 'M', 'Reborn BC', null],
    [null, 'Ninco Endarsan', 'M', 'Reborn BC', null],
    [2, 'Wijanto', 'M', 'Badminkuy', 1],
    [null, 'Derman', 'M', '-', null],
  ];

  it('previews without writing, imports players, categories, teams and seeds, then re-imports as unchanged', async () => {
    const admin = await seedMember('ADMIN', `drawing-${randomUUID()}@example.test`);
    const headers = bearer((await login(admin.email, admin.password)).token);
    const tournamentId = (await request(app).post('/api/v1/admin/tournaments').set(headers).send({ name: 'PBSI Bali', slug: `pbsi-${randomUUID().slice(0, 8)}`, communityId: admin.communityId })).body.data.id as string;
    const tpa = (await request(app).post(`/api/v1/admin/tournaments/${tournamentId}/categories`).set(headers).send({ name: 'Tunggal Pemula Putra', code: 'TPA', discipline: 'SINGLES' })).body.data.id as string;
    const preview = (fileBase64: string) => request(app).post(`/api/v1/admin/tournaments/${tournamentId}/participant-import/preview`).set(headers).send({ fileName: 'drawing.xlsx', fileBase64 });
    const commit = (fileBase64: string) => request(app).post(`/api/v1/admin/tournaments/${tournamentId}/participant-import`).set({ ...headers, 'Idempotency-Key': randomUUID() }).send({ fileName: 'drawing.xlsx', fileBase64 });
    const teamsOf = async (categoryId: string) => connection.db.select().from(teams).where(eq(teams.categoryId, categoryId)).orderBy(asc(teams.displayName));

    const first = await preview(drawing(GDP));
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.data).toMatchObject({ saved: false, playersToCreate: 7, playersMatched: 0, skipped: [] });
    expect(first.body.data.categories).toEqual([
      expect.objectContaining({ code: 'TPA', categoryId: tpa, categoryName: 'Tunggal Pemula Putra', action: 'UPDATE', discipline: 'SINGLES', entries: 3, teamsToCreate: 3, seeded: 2 }),
      expect.objectContaining({ code: 'GDP', action: 'CREATE', discipline: 'DOUBLES', entries: 2, teamsToCreate: 2, seeded: 1 }),
    ]);
    // The preview is rolled back.
    expect(await teamsOf(tpa)).toHaveLength(0);
    expect(await connection.db.select().from(tournamentCategories).where(eq(tournamentCategories.tournamentId, tournamentId))).toHaveLength(1);

    const saved = await commit(drawing(GDP));
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.data).toMatchObject({ saved: true, playersToCreate: 7 });
    const tpaTeams = await teamsOf(tpa);
    expect(tpaTeams.map((team) => [team.displayName, team.seed, team.clubName])).toEqual([
      ['Elvan Mahika Pesona Pay', 1, 'CHAMPION BALI JAYA'],
      ['I Gede Arvino Gamaliel Putra', 2, 'ANUGERAH, DENPASAR'],
      ['Komang Darmawan', null, 'Candra Kirana'],
    ]);
    const gdp = (await connection.db.select().from(tournamentCategories).where(and(eq(tournamentCategories.tournamentId, tournamentId), eq(tournamentCategories.code, 'GDP'))))[0]!;
    expect(gdp).toMatchObject({ name: 'GDP', discipline: 'DOUBLES', competitionMode: 'INDIVIDUAL' });
    expect((await teamsOf(gdp.id)).map((team) => [team.displayName, team.seed, team.clubName])).toEqual([
      ['Marcello Risal / Ninco Endarsan', null, 'Reborn BC'],
      ['Wijanto / Derman', 1, 'Badminkuy'],
    ]);
    // Confirmed registrations with their team and members, as confirming by hand leaves them.
    const gdpRegistrations = await connection.db.select().from(registrations).where(eq(registrations.categoryId, gdp.id));
    expect(gdpRegistrations.map((row) => row.status)).toEqual(['CONFIRMED', 'CONFIRMED']);
    const members = await connection.db.select().from(teamMembers).where(eq(teamMembers.teamId, gdpRegistrations[0]!.teamId!)).orderBy(asc(teamMembers.position));
    expect(members.map((member) => (member.snapshot as { fullName: string }).fullName)).toEqual([gdpRegistrations[0]!.playerOneSnapshot, gdpRegistrations[0]!.playerTwoSnapshot].map((snapshot) => (snapshot as { fullName: string }).fullName));
    const roster = await request(app).get(`/api/v1/admin/categories/${gdp.id}/registrations`).set(headers);
    expect(roster.status, JSON.stringify(roster.body)).toBe(200);
    expect(roster.body.data).toHaveLength(2);
    const elroi = (await connection.db.select().from(players).where(eq(players.fullName, 'Elvan Mahika Pesona Pay')))[0]!;
    expect((await connection.db.select().from(communityPlayerProfiles).where(eq(communityPlayerProfiles.playerId, elroi.id)))[0]).toMatchObject({ gender: 'MALE', birthDate: '2013-03-25' });
    expect(await connection.db.select().from(externalLinks).where(and(eq(externalLinks.source, 'PBSI'), eq(externalLinks.externalId, '313000001')))).toEqual([expect.objectContaining({ localId: elroi.id, entityType: 'PLAYER' })]);

    // The order of play that follows finds every category and team by itself.
    const oop = buildXlsx([{ name: 'Saturday 12 Dec 2026', rows: [ORDER_OF_PLAY_HEADER,
      ['Sat 12/12/2026 09:00', 'TPA', '1', 'R16', 'Elvan Mahika Pesona Pay (CHAMPION BALI JAYA)[1]', 'Komang Darmawan (Candra Kirana)'],
      ['Sat 12/12/2026 09:30', 'GDP', '1', 'SF', 'Marcello Risal+Ninco Endarsan (Reborn BC)', 'Wijanto+Derman (Badminkuy)[1]'],
    ] }]).toString('base64');
    const schedule = await request(app).post(`/api/v1/admin/tournaments/${tournamentId}/schedule-import/preview`).set(headers).send({ fileName: 'oop.xlsx', fileBase64: oop });
    expect(schedule.status, JSON.stringify(schedule.body)).toBe(200);
    expect(schedule.body.data.events.map((event: { source: string; categoryId: string; matchedBy: string }) => [event.source, event.categoryId, event.matchedBy])).toEqual([['TPA', tpa, 'AUTO'], ['GDP', gdp.id, 'AUTO']]);
    expect(schedule.body.data.teams).toHaveLength(4);
    expect(schedule.body.data.teams.every((team: { teamId: string | null; matchedBy: string }) => team.teamId !== null && team.matchedBy === 'AUTO')).toBe(true);

    // The same file again changes nothing; a changed partner is reported, not applied.
    const again = await commit(drawing([...GDP.slice(0, 3), [null, 'Kadek Baru', 'M', 'Badminkuy', null]]));
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.data).toMatchObject({ playersToCreate: 1, playersMatched: 6 });
    expect(again.body.data.categories).toEqual([
      expect.objectContaining({ code: 'TPA', teamsToCreate: 0, unchanged: 3, seeded: 2 }),
      expect.objectContaining({ code: 'GDP', action: 'UPDATE', teamsToCreate: 0, unchanged: 1, notes: [expect.stringContaining('1 pendaftaran di kategori ini tidak ada di file')] }),
    ]);
    expect(again.body.data.skipped).toEqual([{ sheet: 'GDP', row: 4, reason: expect.stringContaining('Ganti pemain') }]);
    expect(await teamsOf(gdp.id)).toHaveLength(2);
  });

  it('imports squads into a team category, and asks for that category when it is missing', async () => {
    const admin = await seedMember('ADMIN', `squads-${randomUUID()}@example.test`);
    const headers = bearer((await login(admin.email, admin.password)).token);
    const tournamentId = (await request(app).post('/api/v1/admin/tournaments').set(headers).send({ name: 'Beregu', slug: `beregu-${randomUUID().slice(0, 8)}`, communityId: admin.communityId })).body.data.id as string;
    const file = (rows: (string | number | null)[][]) => ({ fileName: 'beregu.xlsx', fileBase64: buildXlsx([{ name: 'BEREGU - Main Draw', rows: [['No.', 'Name', 'Gender', 'Club'], ...rows] }]).toString('base64') });
    const preview = (rows: (string | number | null)[][]) => request(app).post(`/api/v1/admin/tournaments/${tournamentId}/participant-import/preview`).set(headers).send(file(rows));
    const commit = (rows: (string | number | null)[][]) => request(app).post(`/api/v1/admin/tournaments/${tournamentId}/participant-import`).set({ ...headers, 'Idempotency-Key': randomUUID() }).send(file(rows));
    const KECAK = [[1, 'RAE', null, 'KECAK'], [null, 'DEWA', null, 'KECAK'], [null, 'CRIS', null, 'KECAK']];
    const AGUNG = [[2, 'WIRA', null, 'AGUNG'], [null, 'DEWA', null, 'AGUNG'], [null, 'RISMA', null, 'AGUNG']];
    const SHORT = [[3, 'JULVAN', null, 'BATUR'], [null, 'EKA', null, 'BATUR']];

    // Without the category nothing is made, not even an empty doubles one.
    const missing = await commit([...KECAK, ...AGUNG]);
    expect(missing.status, JSON.stringify(missing.body)).toBe(200);
    expect(missing.body.data).toMatchObject({ playersToCreate: 0, skipped: [], categories: [expect.objectContaining({ code: 'BEREGU', action: 'BLOCKED', needsTeamCategory: true, entries: 2, categoryId: null, notes: [expect.stringContaining('kategori beregu dengan kode BEREGU')] })] });
    expect(await connection.db.select().from(tournamentCategories).where(eq(tournamentCategories.tournamentId, tournamentId))).toHaveLength(0);

    const created = await request(app).post(`/api/v1/admin/tournaments/${tournamentId}/categories`).set(headers).send({ name: 'Beregu Campuran', code: 'BEREGU', discipline: 'DOUBLES', competitionMode: 'TEAM', rosterSize: 3, rosterMaxSize: 3, minTeams: 2, configuration: twoTeamConfiguration() });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const categoryId = created.body.data.id as string;
    const teamsOf = () => connection.db.select().from(teams).where(eq(teams.categoryId, categoryId)).orderBy(asc(teams.displayName));

    const first = await preview([...KECAK, ...AGUNG, ...SHORT]);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    // The short squad's players are not created either.
    expect(first.body.data).toMatchObject({ saved: false, playersToCreate: 6, skipped: [{ sheet: 'BEREGU - Main Draw', row: 8, reason: expect.stringContaining('harus tepat 3 pemain, bukan 2') }] });
    expect(first.body.data.categories).toEqual([expect.objectContaining({ categoryId, categoryName: 'Beregu Campuran', competitionMode: 'TEAM', action: 'UPDATE', entries: 3, teamsToCreate: 2, unchanged: 0 })]);
    expect(await teamsOf()).toHaveLength(0);

    const saved = await commit([...KECAK, ...AGUNG, ...SHORT]);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect((await teamsOf()).map((team) => [team.displayName, team.clubName])).toEqual([['AGUNG', 'AGUNG'], ['KECAK', 'KECAK']]);
    expect(await connection.db.select().from(registrations).where(eq(registrations.categoryId, categoryId))).toHaveLength(0);
    // The squads as the category page lists them.
    const listed = await request(app).get(`/api/v1/admin/categories/${categoryId}/teams`).set(headers);
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    expect(JSON.stringify(listed.body.data.find((team: { displayName: string }) => team.displayName === 'KECAK'))).toMatch(/RAE.*DEWA.*CRIS/);

    // Again: unchanged. A changed squad is reported, not applied.
    const again = await commit([...KECAK, ...AGUNG.slice(0, 2), [null, 'BARU', null, 'AGUNG']]);
    expect(again.body.data.categories).toEqual([expect.objectContaining({ teamsToCreate: 0, unchanged: 1 })]);
    expect(again.body.data.skipped).toEqual([{ sheet: 'BEREGU - Main Draw', row: 5, reason: expect.stringContaining('susunan pemain yang berbeda') }]);
    expect(await teamsOf()).toHaveLength(2);
  });
});

describe('order of play import and match desk', () => {
  const ROW_TITLE = [['BROSIST 1 ST ANNIVERSARY'], ['Matches of Friday 13/11/2026'], ORDER_OF_PLAY_HEADER];
  const fileOf = (rows: (string | number | null)[][]) =>
    buildXlsx([{ name: 'Matches', rows: [...ROW_TITLE, ...rows] }]).toString('base64');
  const ROWS = [
    ['06:15', 'KELAS B - Group 07', '#2', 'RR1', 'Kadek Aurelia Erna+Komang Wijaya (PB HAPPY)', '(ShuttleX) Eko Julian Danang Setiawan+I Made Sura Pratama'],
    ['06:15', 'KELAS B - Group 07', '#1', 'RR1', 'Marcello Rizal Efendi+Nino Endarsan (REBORN BC)', '(Pura Demak) Erman Sulanto+Roni Kusuma'],
    ['07:00', 'KELAS B - Group 07', '#3', 'RR2', 'Kadek Aurelia Erna+Komang Wijaya (PB HAPPY)', '(REBORN BC) Marcello Rizal Efendi+Nino Endarsan'],
  ];

  async function fixture() {
    const admin = await seedMember('ADMIN', `oop-${randomUUID()}@example.test`);
    const headers = bearer((await login(admin.email, admin.password)).token);
    const tournament = await request(app).post('/api/v1/admin/tournaments').set(headers).send({ name: 'Brosist', slug: `brosist-${randomUUID().slice(0, 8)}`, communityId: admin.communityId, timezone: 'Asia/Makassar' });
    const tournamentId = tournament.body.data.id as string;
    const category = await request(app).post(`/api/v1/admin/tournaments/${tournamentId}/categories`).set(headers).send({ name: 'Kelas B', code: 'KB', discipline: 'DOUBLES', format: 'GROUP_KNOCKOUT', configuration: DEFAULT_EXAMPLE_CONFIGURATION });
    expect(category.status, JSON.stringify(category.body)).toBe(201);
    const categoryId = category.body.data.id as string;
    const pairs: Record<string, [string, string]> = {
      happy: ['Kadek Aurelia Erna', 'Komang Wijaya'],
      reborn: ['Marcello Rizal Efendi', 'Nino Endarsan'],
      demak: ['Erman Sulanto', 'Kadek Adrian Sapitra'],
      shuttle: ['Eko Julian Danang Setiawan', 'I Made Sura Pratama'],
    };
    const teamIds: Record<string, string> = {};
    for (const [key, names] of Object.entries(pairs)) {
      const teamId = randomUUID();
      teamIds[key] = teamId;
      await connection.db.insert(teams).values({ id: teamId, categoryId, displayName: names.join(' / ') });
      for (const [index, fullName] of names.entries()) {
        const playerId = randomUUID();
        await connection.db.insert(players).values({ id: playerId, fullName });
        await connection.db.insert(teamMembers).values({ id: randomUUID(), teamId, categoryId, playerId, position: index + 1 });
      }
    }
    const courtIds = [randomUUID(), randomUUID()];
    await connection.db.insert(courts).values(courtIds.map((id, index) => ({ id, tournamentId, name: `Lapangan ${index + 1}`, displayOrder: index })));
    const preview = (body: Record<string, unknown>) => request(app).post(`/api/v1/admin/tournaments/${tournamentId}/schedule-import/preview`).set(headers).send({ fileName: 'oop.xlsx', ...body });
    const commit = (body: Record<string, unknown>) => request(app).post(`/api/v1/admin/tournaments/${tournamentId}/schedule-import`).set({ ...headers, 'Idempotency-Key': randomUUID() }).send({ fileName: 'oop.xlsx', ...body });
    const imported = async () => (await connection.db.select().from(matches).where(eq(matches.categoryId, categoryId)).orderBy(asc(matches.playOrder)));
    return { headers, tournamentId, categoryId, teamIds, courtIds, preview, commit, imported };
  }

  it('completes a tournament whose imported matches are all over, and opens its categories again on reopen', async () => {
    const { headers, tournamentId, categoryId, teamIds, preview, commit } = await fixture();
    const fileBase64 = fileOf(ROWS);
    const changed = (await preview({ fileBase64 })).body.data.teams.find((team: { source: string }) => team.source.startsWith('Erman Sulanto+Roni Kusuma'));
    expect((await commit({ fileBase64, teamMappings: { [changed.key]: teamIds.demak } })).status).toBe(200);
    await connection.db.update(tournaments).set({ status: 'IN_PROGRESS' }).where(eq(tournaments.id, tournamentId));
    const act = (action: string, body: Record<string, unknown> = {}) => request(app).post(`/api/v1/admin/tournaments/${tournamentId}/${action}`).set({ ...headers, 'Idempotency-Key': randomUUID() }).send(body);
    const categoryStatus = async () => (await connection.db.select().from(tournamentCategories).where(eq(tournamentCategories.id, categoryId)))[0]?.status;
    const before = await categoryStatus();

    const early = await act('complete');
    expect(early.status).toBeGreaterThanOrEqual(400);
    expect(early.body.error.message).toBe('Masih ada partai yang belum selesai: Kelas B (3 partai)');
    expect(await categoryStatus()).toBe(before);

    await connection.db.update(matches).set({ status: 'CANCELLED' }).where(eq(matches.categoryId, categoryId));
    const done = await act('complete');
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.data.status).toBe('COMPLETED');
    expect(await categoryStatus()).toBe('COMPLETED');

    expect((await act('reopen', { reason: 'Ada hasil yang perlu dibetulkan' })).status).toBe(200);
    expect(await categoryStatus()).toBe('REGISTRATION');
  });

  it('previews, asks for the team whose partner changed, imports, then re-imports by itself', async () => {
    const { categoryId, teamIds, preview, commit, imported } = await fixture();
    const fileBase64 = fileOf(ROWS);

    const first = await preview({ fileBase64 });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.data.events).toEqual([expect.objectContaining({ source: 'KELAS B', categoryId, matchedBy: 'AUTO', matches: 3, groups: ['Grup 07'] })]);
    const changed = first.body.data.teams.find((team: { source: string }) => team.source.startsWith('Erman Sulanto+Roni Kusuma'));
    expect(changed).toMatchObject({ teamId: null, matchedBy: 'NONE', suggestions: [{ teamId: teamIds.demak, reason: 'PARTNER_CHANGED' }] });
    expect(first.body.data.summary).toEqual({ create: 2, update: 0, unchanged: 0, locked: 0, blocked: 1 });
    expect(first.body.data.ready).toBe(false);
    // Nothing can be saved while a team is undecided.
    expect((await commit({ fileBase64 })).status).toBe(400);

    const teamMappings = { [changed.key]: teamIds.demak };
    const saved = await commit({ fileBase64, teamMappings });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.data).toMatchObject({ saved: true, summary: { create: 3, blocked: 0 } });
    const rows = await imported();
    expect(rows.map((row) => [row.externalRef, row.playOrder, row.matchNumber, row.roundLabel, row.scheduledAt && new Date(row.scheduledAt).toISOString()])).toEqual([
      ['KELAS B - Group 07#2', 1, 2, 'Grup 07 · Putaran 1', '2026-11-12T22:15:00.000Z'],
      ['KELAS B - Group 07#1', 2, 1, 'Grup 07 · Putaran 1', '2026-11-12T22:15:00.000Z'],
      ['KELAS B - Group 07#3', 3, 3, 'Grup 07 · Putaran 2', '2026-11-12T23:00:00.000Z'],
    ]);
    expect(rows[1]!.awayTeamId).toBe(teamIds.demak);
    expect((await connection.db.select().from(tournamentCategories).where(eq(tournamentCategories.id, categoryId)))[0]?.scheduleSource).toBe('IMPORT');
    expect((await connection.db.select().from(stages).where(eq(stages.categoryId, categoryId))).map((stage) => [stage.name, stage.status])).toEqual([['Jadwal impor', 'ACTIVE']]);

    // The next file finds the changed pair on its own and changes nothing.
    const again = await preview({ fileBase64 });
    expect(again.body.data).toMatchObject({ ready: true, summary: { create: 0, unchanged: 3 } });
    expect(again.body.data.teams.find((team: { key: string }) => team.key === changed.key)).toMatchObject({ teamId: teamIds.demak, matchedBy: 'SAVED' });

    // A moved time updates; a match already being played here is left alone.
    await connection.db.update(matches).set({ status: 'IN_PROGRESS', startedAt: new Date().toISOString() }).where(eq(matches.id, rows[0]!.id));
    const moved = ROWS.map((row) => (row[2] === '#1' ? row : ['07:30', ...row.slice(1)]));
    const update = await commit({ fileBase64: fileOf(moved) });
    expect(update.status, JSON.stringify(update.body)).toBe(200);
    expect(update.body.data.summary).toMatchObject({ update: 1, unchanged: 1, locked: 1 });
    const after = await imported();
    expect(new Date(after[0]!.scheduledAt!).toISOString()).toBe('2026-11-12T22:15:00.000Z');
    expect(new Date(after[2]!.scheduledAt!).toISOString()).toBe('2026-11-12T23:30:00.000Z');
  });

  it('imports a file without an Nr column and re-imports it by the pairs playing, not by place', async () => {
    const { teamIds, preview, commit, imported } = await fixture();
    // The same matches, exported without the Nr column.
    const withoutNr = (rows: (string | number | null)[][]) => buildXlsx([{
      name: 'Matches',
      rows: [ROW_TITLE[0]!, ROW_TITLE[1]!, ['Time', 'Event', 'Round', 'Team 1', 'Team 2'], ...rows.map((row) => [row[0]!, row[1]!, ...row.slice(3)])],
    }]).toString('base64');
    const fileBase64 = withoutNr(ROWS);

    const first = await preview({ fileBase64 });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.data.warnings[0]).toContain('tidak punya kolom Nr');
    const changed = first.body.data.teams.find((team: { teamId: string | null }) => team.teamId === null);
    const saved = await commit({ fileBase64, teamMappings: { [changed.key]: teamIds.demak } });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.data.summary).toMatchObject({ create: 3, blocked: 0 });
    const rows = await imported();
    expect(rows.map((row) => [row.matchNumber, row.roundLabel])).toEqual([[1, 'Grup 07 · Putaran 1'], [2, 'Grup 07 · Putaran 1'], [3, 'Grup 07 · Putaran 2']]);
    expect(rows[0]!.externalRef).toBe('KELAS B - Group 07#RR1:eko julian danang setiawan|i made sura pratama~kadek aurelia erna|komang wijaya');

    // A later file lists the day in another order with new times: the same three matches
    // are found by their pairs, two are moved, none is created and none goes stale.
    const reordered = [ROWS[2]!, ['08:00', ...ROWS[0]!.slice(1)], ['08:00', ...ROWS[1]!.slice(1)]];
    const again = await preview({ fileBase64: withoutNr(reordered) });
    expect(again.body.data).toMatchObject({ ready: true, summary: { create: 0, update: 2, unchanged: 1 }, stale: [] });
    expect((await commit({ fileBase64: withoutNr(reordered) })).status).toBe(200);
    const after = await imported();
    expect(after).toHaveLength(3);
    expect(new Date(after.find((row) => row.id === rows[0]!.id)!.scheduledAt!).toISOString()).toBe('2026-11-13T00:00:00.000Z');
  });

  it('imports a match given a day and a turn but no time, without inventing a time, and takes a time given later', async () => {
    const { headers, preview, commit, imported } = await fixture();
    const header = [ROW_TITLE[0]!, ROW_TITLE[1]!, ['Time', 'Event', 'Round', 'Team 1', 'Team 2']];
    const happy = 'Kadek Aurelia Erna+Komang Wijaya (PB HAPPY)';
    const shuttle = 'Eko Julian Danang Setiawan+I Made Sura Pratama (ShuttleX)';
    const file = (time: string) => buildXlsx([{ name: 'Matches', rows: [...header, [time, 'KELAS B', 'Final', happy, shuttle]] }]).toString('base64');

    const first = await preview({ fileBase64: file('Sat 12/12/2026 #2') });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.data.matches[0]).toMatchObject({ scheduledAt: null, scheduledDay: '2026-12-12', turn: 2, action: 'CREATE' });
    expect(first.body.data.warnings).toContain('KELAS B #1: tanpa jam, diimpor di hari 2026-12-12 giliran #2.');
    expect((await commit({ fileBase64: file('Sat 12/12/2026 #2') })).status).toBe(200);
    const [final] = await imported();
    expect(final).toMatchObject({ scheduledAt: null, scheduledDay: '2026-12-12', turn: 2 });
    const detail = await request(app).get(`/api/v1/admin/matches/${final!.id}`).set(headers);
    expect(detail.body.data).toMatchObject({ scheduledAt: null, scheduledDay: '2026-12-12', turn: 2 });

    // Another turn is a change; the same file again is not.
    expect((await preview({ fileBase64: file('Sat 12/12/2026 #2') })).body.data.summary).toMatchObject({ unchanged: 1, update: 0 });
    const moved = await preview({ fileBase64: file('Sat 12/12/2026 #3') });
    expect(moved.body.data.matches[0].changes).toContain('Hari atau giliran berubah');

    // A time given later wins: the day and turn are no longer shown.
    expect((await commit({ fileBase64: file('Sat 12/12/2026 13:00') })).status).toBe(200);
    const timed = await request(app).get(`/api/v1/admin/matches/${final!.id}`).set(headers);
    expect(timed.body.data).toMatchObject({ scheduledAt: '2026-12-12T05:00:00.000Z', scheduledDay: null, turn: null });

    // The match page's schedule form: clear the time, keep a day and a turn.
    const dayOnly = await request(app).patch(`/api/v1/admin/matches/${final!.id}/schedule`).set(headers)
      .send({ courtId: null, scheduledAt: null, scheduledDay: '2026-12-13', turn: 4 });
    expect(dayOnly.status, JSON.stringify(dayOnly.body)).toBe(200);
    expect(dayOnly.body.data).toMatchObject({ scheduledAt: null, scheduledDay: '2026-12-13', turn: 4 });
    const badTurn = await request(app).patch(`/api/v1/admin/matches/${final!.id}/schedule`).set(headers)
      .send({ scheduledAt: null, scheduledDay: '2026-12-13', turn: 0 });
    expect(badTurn.status).toBe(400);
    // Given a time again, the form clears the day and the turn.
    const retimed = await request(app).patch(`/api/v1/admin/matches/${final!.id}/schedule`).set(headers)
      .send({ scheduledAt: '2026-12-13T01:00:00.000Z', scheduledDay: null, turn: null });
    expect(retimed.body.data).toMatchObject({ scheduledAt: '2026-12-13T01:00:00.000Z', scheduledDay: null, turn: null });
  });

  it('imports an undecided knockout slot ("A or B") with no team, then fills that same match when a later file names the pair', async () => {
    const { teamIds, preview, commit, imported } = await fixture();
    const header = [ROW_TITLE[0]!, ROW_TITLE[1]!, ['Time', 'Event', 'Round', 'Team 1', 'Team 2']];
    const happy = 'Kadek Aurelia Erna+Komang Wijaya (PB HAPPY)';
    const reborn = 'Marcello Rizal Efendi+Nino Endarsan (REBORN BC)';
    const demak = 'Erman Sulanto+Kadek Adrian Sapitra (Pura Demak)';
    const shuttle = 'Eko Julian Danang Setiawan+I Made Sura Pratama (ShuttleX)';
    const file = (rows: string[][]) => buildXlsx([{ name: 'Matches', rows: [...header, ...rows] }]).toString('base64');

    // The semifinal's players are not known yet: each slot is "winner of A or B".
    const undecided = file([['09:00', 'KELAS B', 'SF', `${happy} or ${reborn}`, `${demak} atau ${shuttle}`]]);
    const first = await preview({ fileBase64: undecided });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    // Nothing to pick: an undecided slot is no team.
    expect(first.body.data.teams).toEqual([]);
    expect(first.body.data).toMatchObject({ ready: true, summary: { create: 1, blocked: 0 } });
    expect((await commit({ fileBase64: undecided })).status).toBe(200);
    const [semifinal] = await imported();
    expect(semifinal).toMatchObject({ homeTeamId: null, awayTeamId: null, roundLabel: 'Semifinal' });

    // The next file names the pairs (and the order of the sides changed): the same match
    // is filled in, nothing is created, and nothing is listed as stale.
    const decided = file([['09:30', 'KELAS B', 'SF', shuttle, reborn]]);
    const second = await preview({ fileBase64: decided });
    expect(second.body.data).toMatchObject({ ready: true, summary: { create: 0, update: 1 }, stale: [] });
    expect(second.body.data.matches[0].changes).toContain('Lawan sudah ditentukan');
    expect((await commit({ fileBase64: decided })).status).toBe(200);
    const after = await imported();
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: semifinal!.id, homeTeamId: teamIds.shuttle, awayTeamId: teamIds.reborn });
    expect(new Date(after[0]!.scheduledAt!).toISOString()).toBe('2026-11-13T01:30:00.000Z');
    // From now on it is known by its pairs: importing the same file again changes nothing.
    expect((await preview({ fileBase64: decided })).body.data.summary).toMatchObject({ create: 0, update: 0, unchanged: 1 });
  });

  it("calls matches to courts, keeps players off two courts, and shows the call on that court's phone", async () => {
    const { headers, tournamentId, teamIds, courtIds, preview, commit, imported } = await fixture();
    const fileBase64 = fileOf(ROWS);
    const key = (await preview({ fileBase64 })).body.data.teams.find((team: { teamId: string | null }) => team.teamId === null).key as string;
    expect((await commit({ fileBase64, teamMappings: { [key]: teamIds.demak } })).status).toBe(200);
    const [second, first, third] = await imported();
    const desk = async () => (await request(app).get(`/api/v1/admin/tournaments/${tournamentId}/call-desk`).set(headers)).body.data;
    const call = (matchId: string, courtId: string) => request(app).post(`/api/v1/admin/matches/${matchId}/call`).set(headers).send({ courtId });

    const before = await desk();
    expect(before.queue.map((match: { id: string }) => match.id)).toEqual([second!.id, first!.id, third!.id]);
    expect(before.courts.map((court: { name: string; playing: unknown; waiting: unknown }) => [court.name, court.playing, court.waiting])).toEqual([['Lapangan 1', null, null], ['Lapangan 2', null, null]]);

    expect((await call(second!.id, courtIds[0]!)).status).toBe(200);
    const called = await desk();
    expect(called.courts[0].waiting).toMatchObject({ id: second!.id, context: { homeTeam: { id: teamIds.happy } } });
    expect(called.queue.find((match: { id: string }) => match.id === third!.id).busy).toBe('Kadek Aurelia Erna / Komang Wijaya sudah dipanggil ke Lapangan 1');
    // The court's phone lists the called match first.
    const phone = await request(app).get(`/api/v1/scorer/tournaments/${tournamentId}/courts/${courtIds[0]}/queue`).set(headers);
    expect(phone.body.data[0]).toMatchObject({ id: second!.id, calledAt: expect.any(String) });
    // The scoreboard also gets each side's club: the community that registered the team,
    // even when its players come from another club.
    await connection.db.update(teams).set({ clubName: 'PB HAPPY' }).where(eq(teams.id, teamIds.happy!));
    const ownClub = await connection.db.execute(sql`update team_members set snapshot = jsonb_build_object(
      'schemaVersion', 1, 'source', 'REGISTRATION', 'capturedAt', '2026-10-01T08:00:00.000Z', 'playerId', player_id::text,
      'fullName', 'Pemain', 'displayName', null, 'gradeLabel', null, 'gradeScheme', null,
      'club', jsonb_build_object('id', null, 'name', 'Independent'), 'city', null, 'country', null)
      where team_id = ${teamIds.happy!} returning id`);
    expect(ownClub.length).toBeGreaterThan(0);
    const withClubs = await request(app).get(`/api/v1/scorer/tournaments/${tournamentId}/courts/${courtIds[0]}/queue`).set(headers);
    expect(withClubs.body.data[0].context.clubs).toEqual({ home: ['PB HAPPY'], away: expect.any(Array) });
    expect(withClubs.body.data[0].context.homeTeam).toEqual({ id: teamIds.happy, displayName: expect.any(String) });

    const busy = await call(third!.id, courtIds[1]!);
    expect(busy.status).toBe(409);
    expect(busy.body.error.code).toBe('TEAM_ALREADY_PLAYING');
    const full = await call(first!.id, courtIds[0]!);
    expect(full.status).toBe(409);
    expect(full.body.error.code).toBe('COURT_OCCUPIED');

    expect((await request(app).post(`/api/v1/admin/matches/${second!.id}/uncall`).set(headers)).status).toBe(200);
    expect((await call(third!.id, courtIds[1]!)).status).toBe(200);
    const after = await desk();
    expect(after.queue.map((match: { id: string }) => match.id)).toEqual([second!.id, first!.id]);
    expect(after.courts[1].waiting.id).toBe(third!.id);

    // A court with a call waiting takes more as a draft: not called, but on its phone's list.
    const lineUp = (matchId: string, courtId: string) => request(app).post(`/api/v1/admin/matches/${matchId}/queue`).set(headers).send({ courtId });
    expect((await lineUp(second!.id, courtIds[1]!)).status).toBe(200);
    const lined = await desk();
    expect(lined.courts[1].queued.map((match: { id: string; calledAt: string | null }) => [match.id, match.calledAt])).toEqual([[second!.id, null]]);
    expect(lined.queue.map((match: { id: string }) => match.id)).toEqual([first!.id]);
    const phone2 = await request(app).get(`/api/v1/scorer/tournaments/${tournamentId}/courts/${courtIds[1]}/queue`).set(headers);
    expect(phone2.body.data.map((match: { id: string }) => match.id)).toEqual([third!.id, second!.id]);
    // A called match is taken back with "Batal panggil", not out of a line.
    expect((await lineUp(third!.id, courtIds[0]!)).body.error.code).toBe('INVALID_MATCH_TRANSITION');
    expect((await request(app).post(`/api/v1/admin/matches/${third!.id}/unqueue`).set(headers)).body.error.code).toBe('INVALID_MATCH_TRANSITION');

    expect((await request(app).post(`/api/v1/admin/matches/${second!.id}/unqueue`).set(headers)).status).toBe(200);
    const back = await desk();
    expect(back.courts[1].queued).toEqual([]);
    expect(back.queue.map((match: { id: string }) => match.id)).toEqual([second!.id, first!.id]);
  });

  it('erases test results: one match, then a whole category, back to not played, and a re-import updates them again', async () => {
    const { headers, tournamentId, categoryId, teamIds, courtIds, preview, commit, imported } = await fixture();
    const fileBase64 = fileOf(ROWS);
    const key = (await preview({ fileBase64 })).body.data.teams.find((team: { teamId: string | null }) => team.teamId === null).key as string;
    const teamMappings = { [key]: teamIds.demak };
    expect((await commit({ fileBase64, teamMappings })).status).toBe(200);
    const [second, first, third] = await imported();
    const revisionOf = async (matchId: string) => (await connection.db.select({ revision: matches.revision }).from(matches).where(eq(matches.id, matchId)))[0]!.revision;
    const scorer = async (path: string, body: Record<string, unknown> = {}) =>
      request(app).post(`/api/v1/scorer/matches/${path}`).set({ ...headers, 'X-Scorer-Device': 'court-phone-1' }).send({ expectedRevision: await revisionOf(path.split('/')[0]!), ...body });

    // A test run on real data: one match is played to the end, another is left running.
    expect((await request(app).post(`/api/v1/admin/matches/${second!.id}/call`).set(headers).send({ courtId: courtIds[0] })).status).toBe(200);
    const walkover = await scorer(`${second!.id}/walkover`, { walkoverAgainstTeamId: teamIds.shuttle });
    expect(walkover.status, JSON.stringify(walkover.body)).toBe(200);
    expect((await request(app).post(`/api/v1/admin/matches/${first!.id}/call`).set(headers).send({ courtId: courtIds[1] })).status).toBe(200);
    expect((await scorer(`${first!.id}/start`)).status).toBe(200);
    const point = await scorer(`${first!.id}/sets/1/point`, { team: 'HOME' });
    expect(point.status, JSON.stringify(point.body)).toBe(200);
    expect((await connection.db.select().from(matchSets).where(eq(matchSets.matchId, first!.id))).length).toBe(1);

    const resetOne = (matchId: string, body: Record<string, unknown> = { reason: 'Tes skor langsung' }) =>
      request(app).post(`/api/v1/admin/matches/${matchId}/reset-result`).set({ ...headers, 'Idempotency-Key': randomUUID() }).send(body);
    // A reason is required, and an unplayed match has nothing to erase.
    expect((await resetOne(second!.id, {})).status).toBe(400);
    expect((await resetOne(third!.id)).status).toBe(409);

    const one = await resetOne(second!.id);
    expect(one.status, JSON.stringify(one.body)).toBe(200);
    expect(one.body.data).toMatchObject({ status: 'SCHEDULED', resultType: null, winnerTeamId: null, walkoverAgainstTeamId: null, courtId: null, calledAt: null, startedAt: null, completedAt: null, sets: [] });
    expect(one.body.data.revision).toBeGreaterThan(second!.revision);

    const all = await request(app).post(`/api/v1/admin/categories/${categoryId}/reset-results`).set({ ...headers, 'Idempotency-Key': randomUUID() }).send({ reason: 'Selesai tes' });
    expect(all.status, JSON.stringify(all.body)).toBe(200);
    expect(all.body.data).toEqual({ reset: 1 });

    const rows = await imported();
    // The fixtures are as imported; nothing of the test run is left.
    expect(rows.map((row) => [row.externalRef, row.status, row.courtId, row.calledAt, row.scorerDeviceId, row.homeSetsWon, row.awaySetsWon])).toEqual([
      ['KELAS B - Group 07#2', 'SCHEDULED', null, null, null, 0, 0],
      ['KELAS B - Group 07#1', 'SCHEDULED', null, null, null, 0, 0],
      ['KELAS B - Group 07#3', 'SCHEDULED', null, null, null, 0, 0],
    ]);
    expect(rows[1]!.awayTeamId).toBe(teamIds.demak);
    expect((await connection.db.select().from(matchSets).where(inArray(matchSets.matchId, rows.map((row) => row.id)))).length).toBe(0);
    const audit = await connection.db.select().from(auditLog).where(and(eq(auditLog.tournamentId, tournamentId), eq(auditLog.action, 'RESET_RESULT')));
    expect(audit.map((entry) => [entry.entityId, entry.reason]).sort()).toEqual([[first!.id, 'Selesai tes'], [second!.id, 'Tes skor langsung']].sort());

    // All back on the desk, and the next file updates them instead of locking them.
    const desk = (await request(app).get(`/api/v1/admin/tournaments/${tournamentId}/call-desk`).set(headers)).body.data;
    expect(desk.queue).toHaveLength(3);
    const again = await preview({ fileBase64 });
    expect(again.body.data.summary).toMatchObject({ unchanged: 3, locked: 0 });
    // Nothing left to erase.
    const none = await request(app).post(`/api/v1/admin/categories/${categoryId}/reset-results`).set({ ...headers, 'Idempotency-Key': randomUUID() }).send({ reason: 'Selesai tes' });
    expect(none.body.data).toEqual({ reset: 0 });
  });

  it('finds nothing to erase in a category drawn in the app and not yet played', async () => {
    const admin = await seedMember('ADMIN', `noreset-${randomUUID()}@example.test`);
    const headers = bearer((await login(admin.email, admin.password)).token);
    const tournament = await request(app).post('/api/v1/admin/tournaments').set(headers).send({ name: 'App draw', slug: `app-${randomUUID().slice(0, 8)}`, communityId: admin.communityId });
    const category = await request(app).post(`/api/v1/admin/tournaments/${tournament.body.data.id}/categories`).set(headers).send({ name: 'Kelas A', code: 'KA', discipline: 'SINGLES', format: 'GROUP_KNOCKOUT', configuration: DEFAULT_EXAMPLE_CONFIGURATION });
    const none = await request(app).post(`/api/v1/admin/categories/${category.body.data.id}/reset-results`).set({ ...headers, 'Idempotency-Key': randomUUID() }).send({ reason: 'Tes' });
    expect(none.status).toBe(200);
    expect(none.body.data).toEqual({ reset: 0 });
  });

  it('a later file lists the matches it no longer has, and deletes only the ones picked', async () => {
    const { headers, tournamentId, categoryId, teamIds, courtIds, preview, commit, imported } = await fixture();
    const first = fileOf(ROWS);
    const key = (await preview({ fileBase64: first })).body.data.teams.find((team: { teamId: string | null }) => team.teamId === null).key as string;
    expect((await commit({ fileBase64: first, teamMappings: { [key]: teamIds.demak } })).status).toBe(200);
    const [second, firstMatch, third] = await imported();
    // #3 was called to a court before the corrected file arrives.
    expect((await request(app).post(`/api/v1/admin/matches/${third!.id}/call`).set(headers).send({ courtId: courtIds[0] })).status).toBe(200);

    // The corrected file no longer has #3.
    const corrected = fileOf(ROWS.filter((row) => row[2] !== '#3'));
    const shown = await preview({ fileBase64: corrected });
    expect(shown.body.data.stale).toEqual([expect.objectContaining({ id: third!.id, categoryId, event: 'KELAS B - Group 07', nr: 3, called: true, home: 'Kadek Aurelia Erna / Komang Wijaya', away: 'Marcello Rizal Efendi / Nino Endarsan' })]);
    expect(shown.body.data.removed).toBe(0);

    // Saving without picking it deletes nothing.
    const kept = await commit({ fileBase64: corrected });
    expect(kept.status, JSON.stringify(kept.body)).toBe(200);
    expect(kept.body.data.removed).toBe(0);
    expect((await imported()).length).toBe(3);

    // A match the file still lists cannot be named for deletion.
    const refused = await commit({ fileBase64: corrected, removeMatchIds: [second!.id] });
    expect(refused.status).toBe(400);
    expect((await imported()).length).toBe(3);

    const removed = await commit({ fileBase64: corrected, removeMatchIds: [third!.id] });
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect(removed.body.data).toMatchObject({ saved: true, removed: 1, stale: [] });
    expect((await imported()).map((row) => row.id)).toEqual([second!.id, firstMatch!.id]);
    const audit = await connection.db.select().from(auditLog).where(and(eq(auditLog.tournamentId, tournamentId), eq(auditLog.action, 'REMOVE_IMPORTED')));
    expect(audit.map((entry) => [entry.entityId, entry.reason])).toEqual([[third!.id, 'Dihapus saat impor ulang jadwal']]);
    // Nothing is left on the court or the desk.
    const desk = (await request(app).get(`/api/v1/admin/tournaments/${tournamentId}/call-desk`).set(headers)).body.data;
    expect(desk.courts[0].waiting).toBeNull();
    expect(desk.queue.map((match: { id: string }) => match.id)).toEqual([second!.id, firstMatch!.id]);
  });

  it('records a walkover at the desk for a side that never came, before play only', async () => {
    const { headers, tournamentId, teamIds, courtIds, preview, commit, imported } = await fixture();
    const fileBase64 = fileOf(ROWS);
    const key = (await preview({ fileBase64 })).body.data.teams.find((team: { teamId: string | null }) => team.teamId === null).key as string;
    expect((await commit({ fileBase64, teamMappings: { [key]: teamIds.demak } })).status).toBe(200);
    const [second, first] = await imported();
    expect((await request(app).post(`/api/v1/admin/matches/${second!.id}/call`).set(headers).send({ courtId: courtIds[0] })).status).toBe(200);
    const walkover = (matchId: string, body: Record<string, unknown>) =>
      request(app).post(`/api/v1/admin/matches/${matchId}/walkover`).set({ ...headers, 'Idempotency-Key': randomUUID() }).send(body);

    const called = (await connection.db.select().from(matches).where(eq(matches.id, second!.id)))[0]!;
    const done = await walkover(called.id, { walkoverAgainstTeamId: called.awayTeamId, expectedRevision: called.revision });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.data).toMatchObject({ status: 'COMPLETED', resultType: 'WALKOVER', winnerTeamId: called.homeTeamId, walkoverAgainstTeamId: called.awayTeamId });
    const audit = await connection.db.select().from(auditLog).where(and(eq(auditLog.tournamentId, tournamentId), eq(auditLog.action, 'WALKOVER')));
    expect(audit.map((entry) => [entry.entityId, entry.reason])).toEqual([[called.id, 'Walkover dari meja panggil']]);
    // The court is free again.
    const desk = (await request(app).get(`/api/v1/admin/tournaments/${tournamentId}/call-desk`).set(headers)).body.data;
    expect(desk.courts[0].waiting).toBeNull();

    // A match under way is ended from the court phone, not the desk.
    await connection.db.update(matches).set({ status: 'IN_PROGRESS', startedAt: new Date().toISOString() }).where(eq(matches.id, first!.id));
    const refused = await walkover(first!.id, { walkoverAgainstTeamId: first!.awayTeamId });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('INVALID_MATCH_TRANSITION');
  });

  it('a court phone calls the tournament referee; the desk sees it on that court until it is handled', async () => {
    const { headers, tournamentId, teamIds, courtIds, preview, commit, imported } = await fixture();
    const fileBase64 = fileOf(ROWS);
    const key = (await preview({ fileBase64 })).body.data.teams.find((team: { teamId: string | null }) => team.teamId === null).key as string;
    expect((await commit({ fileBase64, teamMappings: { [key]: teamIds.demak } })).status).toBe(200);
    const [onCourt, loose] = await imported();
    expect((await request(app).post(`/api/v1/admin/matches/${onCourt!.id}/call`).set(headers).send({ courtId: courtIds[0] })).status).toBe(200);
    const deskCourt = async () => (await request(app).get(`/api/v1/admin/tournaments/${tournamentId}/call-desk`).set(headers)).body.data.courts[0];
    const callPath = `/api/v1/scorer/matches/${onCourt!.id}/referee-call`;
    expect((await deskCourt()).refereeCall).toBeNull();

    const called = await request(app).post(callPath).set(headers).send({ reason: 'SHUTTLES' });
    expect(called.status, JSON.stringify(called.body)).toBe(200);
    expect(called.body.data.refereeCall).toMatchObject({ reason: 'SHUTTLES' });
    expect((await deskCourt()).refereeCall).toMatchObject({ reason: 'SHUTTLES' });
    // The phone reads it back, also inside its match view.
    expect((await request(app).get(callPath).set(headers)).body.data.refereeCall).toMatchObject({ reason: 'SHUTTLES' });
    expect((await request(app).get(`/api/v1/scorer/matches/${onCourt!.id}`).set(headers)).body.data.context.court.refereeCall).toMatchObject({ reason: 'SHUTTLES' });
    expect((await request(app).post(callPath).set(headers).send({ reason: 'NOPE' })).status).toBe(400);
    // A match without a court has nobody to send.
    expect((await request(app).post(`/api/v1/scorer/matches/${loose!.id}/referee-call`).set(headers).send({ reason: 'PROTEST' })).status).toBe(409);

    // The desk marks it handled; the phone sees it gone.
    const resolved = await request(app).post(`/api/v1/admin/courts/${courtIds[0]}/referee-call/resolve`).set(headers).send({});
    expect(resolved.status, JSON.stringify(resolved.body)).toBe(200);
    expect((await deskCourt()).refereeCall).toBeNull();
    expect((await request(app).get(callPath).set(headers)).body.data.refereeCall).toBeNull();

    // Or the referee takes it back.
    await request(app).post(callPath).set(headers).send({ reason: 'PROTEST' });
    expect((await request(app).delete(callPath).set(headers)).body.data.refereeCall).toBeNull();
    expect((await deskCourt()).refereeCall).toBeNull();
  });

  it('notes cards once per id, takes one back, and a black card ends the match', async () => {
    const { headers, tournamentId, teamIds, courtIds, preview, commit, imported } = await fixture();
    const fileBase64 = fileOf(ROWS);
    const key = (await preview({ fileBase64 })).body.data.teams.find((team: { teamId: string | null }) => team.teamId === null).key as string;
    expect((await commit({ fileBase64, teamMappings: { [key]: teamIds.demak } })).status).toBe(200);
    const row = (await imported())[0]!;
    const base = `/api/v1/scorer/matches/${row.id}`;
    const phone = { ...headers, 'X-Scorer-Device': 'phone-court-1' };
    const note = (kind: string, extra: Record<string, unknown> = {}) => ({ id: randomUUID(), kind, side: 'HOME', playerName: 'Alice', setNumber: 1, homeScore: 0, awayScore: 0, occurredAt: new Date().toISOString(), ...extra });

    // Only while it is being played.
    expect((await request(app).post(`${base}/incidents`).set(phone).send(note('WARNING'))).status).toBe(409);
    expect((await request(app).post(`/api/v1/admin/matches/${row.id}/call`).set(headers).send({ courtId: courtIds[0] })).status).toBe(200);
    expect((await request(app).post(`${base}/start`).set(phone).send({})).status).toBe(200);

    const yellow = note('WARNING');
    const first = await request(app).post(`${base}/incidents`).set(phone).send(yellow);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.data.incidents).toEqual([yellow]);
    const again = await request(app).post(`${base}/incidents`).set(phone).send(yellow);
    expect(again.status).toBe(200);
    expect(again.body.data.incidents).toHaveLength(1);
    expect(again.body.data.revision).toBe(first.body.data.revision);

    // Another phone may not; a card needs its player; a black card has its own route.
    expect((await request(app).post(`${base}/incidents`).set({ ...headers, 'X-Scorer-Device': 'phone-other' }).send(note('INJURY'))).status).toBe(409);
    expect((await request(app).post(`${base}/incidents`).set(phone).send(note('FAULT', { side: null, playerName: null }))).status).toBe(400);
    expect((await request(app).post(`${base}/incidents`).set(phone).send(note('DISQUALIFICATION'))).status).toBe(400);

    const stop = note('SUSPENSION', { side: null, playerName: null });
    expect((await request(app).post(`${base}/incidents`).set(phone).send(stop)).status).toBe(200);
    const removed = await request(app).delete(`${base}/incidents/${yellow.id}`).set(phone);
    expect(removed.body.data.incidents).toEqual([stop]);
    expect((await request(app).delete(`${base}/incidents/${yellow.id}`).set(phone)).status).toBe(200);
    const audit = await connection.db.select().from(auditLog).where(and(eq(auditLog.tournamentId, tournamentId), eq(auditLog.action, 'REMOVE_INCIDENT')));
    expect(audit).toHaveLength(1);

    const incident = note('DISQUALIFICATION', { side: 'AWAY', playerName: 'Bob' });
    const black = await request(app).post(`${base}/disqualify`).set(phone).send({ incident });
    expect(black.status, JSON.stringify(black.body)).toBe(200);
    expect(black.body.data).toMatchObject({ status: 'COMPLETED', resultType: 'DISQUALIFICATION', winnerTeamId: row.homeTeamId, retiredTeamId: row.awayTeamId });
    const admin = (await request(app).get(`/api/v1/admin/matches/${row.id}`).set(headers)).body.data;
    expect(admin.incidents.map((entry: { kind: string; playerName: string | null }) => [entry.kind, entry.playerName])).toEqual([['SUSPENSION', null], ['DISQUALIFICATION', 'Bob']]);

    // Emptying the result takes the notes with it.
    expect((await request(app).post(`/api/v1/admin/matches/${row.id}/reset-result`).set({ ...headers, 'Idempotency-Key': randomUUID() }).send({ reason: 'Tes' })).status).toBe(200);
    expect((await request(app).get(`/api/v1/admin/matches/${row.id}`).set(headers)).body.data.incidents).toEqual([]);
  });

  it('keeps the rallies of a game for the scoresheet without touching the match', async () => {
    const { headers, teamIds, courtIds, preview, commit, imported } = await fixture();
    const fileBase64 = fileOf(ROWS);
    const key = (await preview({ fileBase64 })).body.data.teams.find((team: { teamId: string | null }) => team.teamId === null).key as string;
    expect((await commit({ fileBase64, teamMappings: { [key]: teamIds.demak } })).status).toBe(200);
    const row = (await imported())[0]!;
    const base = `/api/v1/scorer/matches/${row.id}`;
    const rallyPath = `/api/v1/rally-logs/matches/${row.id}/sets/1`;
    const phone = { ...headers, 'X-Scorer-Device': 'phone-court-1' };
    const rally = (side: string) => ({ side, service: null });
    const sheet = async () => (await request(app).get(`/api/v1/admin/matches/${row.id}/scoresheet`).set(headers)).body.data;
    const revision = async () => (await connection.db.select({ revision: matches.revision }).from(matches).where(eq(matches.id, row.id)))[0]!.revision;

    expect((await request(app).post(`/api/v1/admin/matches/${row.id}/call`).set(headers).send({ courtId: courtIds[0] })).status).toBe(200);
    expect((await request(app).post(`${base}/start`).set(phone).send({})).status).toBe(200);
    await request(app).post(`${base}/sets`).set(phone).send({ setNumber: 1 });
    expect((await request(app).put(`${base}/sets/1/score`).set(phone).send({ homeScore: 2, awayScore: 1, previousHomeScore: 0, previousAwayScore: 0 })).status).toBe(200);

    const before = await revision();
    expect((await request(app).put(rallyPath).send({ rallies: [rally('HOME')] })).status).toBe(401);
    expect((await request(app).put(rallyPath).set(phone).send({ rallies: [] })).status).toBe(400);
    // Not the score: kept, but left off the sheet.
    expect((await request(app).put(rallyPath).set(phone).send({ rallies: [rally('HOME')] })).status).toBe(200);
    expect((await sheet()).games).toEqual([]);
    const rallies = [rally('HOME'), rally('AWAY'), rally('HOME')];
    const saved = await request(app).put(rallyPath).set(phone).send({ rallies });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    // Its own limit, and the match did not move.
    expect(saved.headers['ratelimit-limit']).toBe('120');
    expect(await revision()).toBe(before);
    expect(await sheet()).toMatchObject({ timezone: expect.any(String), shuttlesUsed: 0, games: [{ setNumber: 1, rallies }] });

    expect((await request(app).post(`/api/v1/admin/matches/${row.id}/reset-result`).set({ ...headers, 'Idempotency-Key': randomUUID() }).send({ reason: 'Tes' })).status).toBe(200);
    expect((await sheet()).games).toEqual([]);
    expect(await connection.db.select().from(matchRallyLogs).where(eq(matchRallyLogs.matchId, row.id))).toEqual([]);
  });

  it('deletes one unstarted imported match, or every unstarted one of a category, never one that started', async () => {
    const { headers, tournamentId, categoryId, teamIds, courtIds, preview, commit, imported } = await fixture();
    const fileBase64 = fileOf(ROWS);
    const key = (await preview({ fileBase64 })).body.data.teams.find((team: { teamId: string | null }) => team.teamId === null).key as string;
    expect((await commit({ fileBase64, teamMappings: { [key]: teamIds.demak } })).status).toBe(200);
    const [second, first, third] = await imported();
    await connection.db.update(matches).set({ status: 'IN_PROGRESS', startedAt: new Date().toISOString() }).where(eq(matches.id, first!.id));
    const remove = (matchId: string, body: Record<string, unknown> = { reason: 'Impor pertama salah' }) =>
      request(app).post(`/api/v1/admin/matches/${matchId}/remove`).set({ ...headers, 'Idempotency-Key': randomUUID() }).send(body);

    expect((await remove(third!.id, {})).status).toBe(400);
    const started = await remove(first!.id);
    expect(started.status).toBe(409);
    expect(started.body.error.code).toBe('INVALID_MATCH_TRANSITION');

    expect((await request(app).post(`/api/v1/admin/matches/${third!.id}/call`).set(headers).send({ courtId: courtIds[0] })).status).toBe(200);
    const one = await remove(third!.id);
    expect(one.status, JSON.stringify(one.body)).toBe(200);
    expect(one.body.data).toEqual({ removed: 1 });
    expect((await imported()).map((row) => row.id)).toEqual([second!.id, first!.id]);
    expect((await remove(third!.id)).status).toBe(404);

    const all = await request(app).post(`/api/v1/admin/categories/${categoryId}/remove-unplayed`).set({ ...headers, 'Idempotency-Key': randomUUID() }).send({ reason: 'Ulang dari awal' });
    expect(all.status, JSON.stringify(all.body)).toBe(200);
    expect(all.body.data).toEqual({ removed: 1 });
    // The one being played stays.
    expect((await imported()).map((row) => [row.id, row.status])).toEqual([[first!.id, 'IN_PROGRESS']]);
    const audit = await connection.db.select().from(auditLog).where(and(eq(auditLog.tournamentId, tournamentId), eq(auditLog.action, 'REMOVE_IMPORTED')));
    expect(audit.map((entry) => entry.reason).sort()).toEqual(['Impor pertama salah', 'Ulang dari awal']);
  });

  it('refuses to delete matches of a category drawn in the app', async () => {
    const admin = await seedMember('ADMIN', `noremove-${randomUUID()}@example.test`);
    const headers = bearer((await login(admin.email, admin.password)).token);
    const tournament = await request(app).post('/api/v1/admin/tournaments').set(headers).send({ name: 'App draw', slug: `app-${randomUUID().slice(0, 8)}`, communityId: admin.communityId });
    const category = await request(app).post(`/api/v1/admin/tournaments/${tournament.body.data.id}/categories`).set(headers).send({ name: 'Kelas A', code: 'KA', discipline: 'SINGLES', format: 'GROUP_KNOCKOUT', configuration: DEFAULT_EXAMPLE_CONFIGURATION });
    const refused = await request(app).post(`/api/v1/admin/categories/${category.body.data.id}/remove-unplayed`).set({ ...headers, 'Idempotency-Key': randomUUID() }).send({ reason: 'Tes' });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('INVALID_STATE_TRANSITION');
  });
});

describe('imported matches follow the category rules', () => {
  it('scores group rounds by the category rules and knockout rounds by their own, and keeps unstarted matches on the latest rules', async () => {
    const admin = await seedMember('ADMIN', `rules-${randomUUID()}@example.test`);
    const headers = bearer((await login(admin.email, admin.password)).token);
    const tournament = await request(app).post('/api/v1/admin/tournaments').set(headers).send({ name: 'Rules', slug: `rules-${randomUUID().slice(0, 8)}`, communityId: admin.communityId, timezone: 'Asia/Makassar' });
    const tournamentId = tournament.body.data.id as string;
    // One game to 21 by default; the semifinal is best of three.
    const configuration = {
      ...DEFAULT_EXAMPLE_CONFIGURATION,
      scoring: { ...DEFAULT_EXAMPLE_CONFIGURATION.scoring, bestOf: 1 },
      knockout: { ...DEFAULT_EXAMPLE_CONFIGURATION.knockout, roundOverrides: [{ roundNumber: 106, bestOf: 3 }] },
    };
    const category = await request(app).post(`/api/v1/admin/tournaments/${tournamentId}/categories`).set(headers).send({ name: 'Kelas B', code: 'KB', discipline: 'SINGLES', format: 'GROUP_KNOCKOUT', configuration });
    expect(category.status, JSON.stringify(category.body)).toBe(201);
    const categoryId = category.body.data.id as string;
    for (const name of ['Alpha', 'Bravo', 'Charlie', 'Delta']) {
      const teamId = randomUUID();
      const playerId = randomUUID();
      await connection.db.insert(teams).values({ id: teamId, categoryId, displayName: name });
      await connection.db.insert(players).values({ id: playerId, fullName: name });
      await connection.db.insert(teamMembers).values({ id: randomUUID(), teamId, categoryId, playerId, position: 1 });
    }
    const fileBase64 = buildXlsx([{ name: 'Saturday 28 Nov 2026', rows: [
      ORDER_OF_PLAY_HEADER,
      ['Sat 28/11/2026 09:00', 'KELAS B - Group 01', '#1', 'RR1', 'Alpha (A)', 'Bravo (B)'],
      ['Sat 28/11/2026 09:00', 'KELAS B - Group 01', '#2', 'RR1', 'Charlie (C)', 'Delta (D)'],
      ['Sat 28/11/2026 13:00', 'KELAS B', '#29', 'SF', 'Alpha (A)', 'Charlie (C)'],
    ] }]).toString('base64');
    const saved = await request(app).post(`/api/v1/admin/tournaments/${tournamentId}/schedule-import`).set({ ...headers, 'Idempotency-Key': randomUUID() }).send({ fileName: 'oop.xlsx', fileBase64 });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const rulesOf = async () => Object.fromEntries(
      (await connection.db.select().from(matches).where(eq(matches.categoryId, categoryId)))
        .map((row) => [row.externalRef, row.scoringRulesSnapshot as { bestOf: number; pointsToWin: number }]),
    );
    const before = await rulesOf();
    expect(before['KELAS B - Group 01#1']).toMatchObject({ bestOf: 1, pointsToWin: 21 });
    expect(before['KELAS B#29']).toMatchObject({ bestOf: 3, pointsToWin: 21 });

    // One group match is under way when the organiser shortens games to 15.
    await connection.db.update(matches).set({ status: 'IN_PROGRESS', startedAt: new Date().toISOString() }).where(eq(matches.externalRef, 'KELAS B - Group 01#1'));
    const current = (await request(app).get(`/api/v1/admin/categories/${categoryId}/configuration`).set(headers)).body.data;
    const changed = await request(app).put(`/api/v1/admin/categories/${categoryId}/configuration`).set(headers)
      .send({ configuration: { ...current, scoring: { ...current.scoring, pointsToWin: 15, maxPoints: 20 } } });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    const after = await rulesOf();
    expect(after['KELAS B - Group 01#1']).toMatchObject({ pointsToWin: 21 });
    expect(after['KELAS B - Group 01#2']).toMatchObject({ bestOf: 1, pointsToWin: 15 });
    expect(after['KELAS B#29']).toMatchObject({ bestOf: 3, pointsToWin: 15 });
  });
});

describe('permanent tournament deletion', () => {
  async function tournamentWithPlay(communityId: string) {
    const tournamentId = randomUUID();
    const categoryId = randomUUID();
    const stageId = randomUUID();
    const bracketId = randomUUID();
    const teamA = randomUUID();
    const teamB = randomUUID();
    const courtId = randomUUID();
    await connection.db.insert(tournaments).values({ id: tournamentId, communityId, slug: `purge-${tournamentId.slice(0, 8)}`, name: 'Turnamen Tes', drawSeed: 1, status: 'IN_PROGRESS' });
    await connection.db.insert(courts).values({ id: courtId, tournamentId, name: 'Lapangan 1', displayOrder: 0 });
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
    const championSlot = randomUUID();
    await connection.db.insert(bracketSlots).values([
      { id: championSlot, bracketId, roundId: championRoundId, categoryId, structuralKey: 'r2s1', slotIndex: 1, sourceType: 'WINNER_OF' },
      { id: sourceA, bracketId, roundId: roundOneId, categoryId, structuralKey: 'r1s1', slotIndex: 1, teamId: teamA, sourceType: 'QUALIFIER', feedsIntoSlotId: championSlot, seedNumber: 1 },
    ]);
    const matchId = randomUUID();
    await connection.db.insert(matches).values({ id: matchId, tournamentId, categoryId, stageId, bracketId, bracketSlotId: sourceA, courtId, roundNumber: 1, roundLabel: 'Final', matchNumber: 1, homeTeamId: teamA, awayTeamId: teamB, status: 'COMPLETED', resultType: 'NORMAL', winnerTeamId: teamA, scoringRulesSnapshot: DEFAULT_EXAMPLE_CONFIGURATION.scoring });
    // What a real event also has: a registered player on a team, and a group with members.
    const playerId = randomUUID();
    await connection.db.insert(players).values({ id: playerId, fullName: `Pemain ${tournamentId.slice(0, 6)}` });
    await connection.db.insert(teamMembers).values({ id: randomUUID(), teamId: teamA, categoryId, playerId, position: 1 });
    await connection.db.insert(registrations).values({ id: randomUUID(), categoryId, status: 'CONFIRMED', playerOneId: playerId, teamId: teamA });
    const groupStageId = randomUUID();
    const groupId = randomUUID();
    await connection.db.insert(stages).values({ id: groupStageId, categoryId, sequence: 2, name: 'Grup', type: 'GROUP' });
    await connection.db.insert(groups).values({ id: groupId, stageId: groupStageId, categoryId, name: 'Grup A', displayOrder: 1 });
    await connection.db.insert(groupMemberships).values({ id: randomUUID(), groupId, teamId: teamA, stageId: groupStageId, categoryId, position: 1, assignmentMethod: 'MANUAL' });
    return { tournamentId, categoryId, courtId, matchId, teamA, playerId };
  }

  it('deletes a cancelled tournament with everything in it, and nothing of another one', async () => {
    const admin = await seedMember('ADMIN', `purge-${randomUUID()}@example.test`);
    const headers = bearer((await login(admin.email, admin.password)).token);
    const doomed = await tournamentWithPlay(admin.communityId);
    const kept = await tournamentWithPlay(admin.communityId);
    const purge = (id: string, body: Record<string, unknown> = { reason: 'Turnamen uji coba' }) =>
      request(app).post(`/api/v1/admin/tournaments/${id}/purge`).set({ ...headers, 'Idempotency-Key': randomUUID() }).send(body);

    // Only after it has been cancelled, and with a reason.
    const early = await purge(doomed.tournamentId);
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe('INVALID_STATE_TRANSITION');
    const cancelled = await request(app).post(`/api/v1/admin/tournaments/${doomed.tournamentId}/cancel`).set(headers).send({ reason: 'Uji coba selesai' });
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    expect((await purge(doomed.tournamentId, {})).status).toBe(400);
    expect((await connection.db.select().from(tournaments).where(eq(tournaments.id, doomed.tournamentId))).length).toBe(1);

    const done = await purge(doomed.tournamentId);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.data).toEqual({ deleted: true });
    const left = async (tournamentId: string, categoryId: string) => ({
      tournaments: (await connection.db.select().from(tournaments).where(eq(tournaments.id, tournamentId))).length,
      categories: (await connection.db.select().from(tournamentCategories).where(eq(tournamentCategories.id, categoryId))).length,
      teams: (await connection.db.select().from(teams).where(eq(teams.categoryId, categoryId))).length,
      matches: (await connection.db.select().from(matches).where(eq(matches.tournamentId, tournamentId))).length,
      courts: (await connection.db.select().from(courts).where(eq(courts.tournamentId, tournamentId))).length,
      brackets: (await connection.db.select().from(brackets).where(eq(brackets.categoryId, categoryId))).length,
      registrations: (await connection.db.select().from(registrations).where(eq(registrations.categoryId, categoryId))).length,
      groups: (await connection.db.select().from(groups).where(eq(groups.categoryId, categoryId))).length,
    });
    expect(await left(doomed.tournamentId, doomed.categoryId)).toEqual({ tournaments: 0, categories: 0, teams: 0, matches: 0, courts: 0, brackets: 0, registrations: 0, groups: 0 });
    expect(await left(kept.tournamentId, kept.categoryId)).toEqual({ tournaments: 1, categories: 1, teams: 2, matches: 1, courts: 1, brackets: 1, registrations: 1, groups: 1 });
    // The players themselves are not the tournament's: they stay in the directory.
    expect((await connection.db.select().from(players).where(eq(players.id, doomed.playerId))).length).toBe(1);

    // The record of the deletion outlives the tournament.
    const audit = await connection.db.select().from(auditLog).where(and(eq(auditLog.tournamentId, doomed.tournamentId), eq(auditLog.action, 'PURGE')));
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ reason: 'Turnamen uji coba', beforeState: { name: 'Turnamen Tes', status: 'CANCELLED', categories: 1, teams: 2, matches: 1 } });
    expect((await purge(doomed.tournamentId)).status).toBe(404);
  });

  it('is refused for an admin of another community, and for a tournament still running', async () => {
    const owner = await seedMember('ADMIN', `own-${randomUUID()}@example.test`);
    const outsider = await seedMember('ADMIN', `out-${randomUUID()}@example.test`);
    const mine = bearer((await login(owner.email, owner.password)).token);
    const theirs = bearer((await login(outsider.email, outsider.password)).token);
    const running = await tournamentWithPlay(owner.communityId);
    await connection.db.update(tournaments).set({ status: 'CANCELLED' }).where(eq(tournaments.id, running.tournamentId));
    const foreign = await request(app).post(`/api/v1/admin/tournaments/${running.tournamentId}/purge`).set({ ...theirs, 'Idempotency-Key': randomUUID() }).send({ reason: 'Bukan milik saya' });
    expect([403, 404]).toContain(foreign.status);
    expect((await connection.db.select().from(tournaments).where(eq(tournaments.id, running.tournamentId))).length).toBe(1);
    const active = await tournamentWithPlay(owner.communityId);
    const refused = await request(app).post(`/api/v1/admin/tournaments/${active.tournamentId}/purge`).set({ ...mine, 'Idempotency-Key': randomUUID() }).send({ reason: 'Masih berjalan' });
    expect(refused.status).toBe(409);
    expect((await connection.db.select().from(matches).where(eq(matches.tournamentId, active.tournamentId))).length).toBe(1);
  });
});

describe('registration by invitation only', () => {
  it('refuses a stranger and lets the invited address create its account', async () => {
    const owner = await seedMember('OWNER', `closed-${randomUUID()}@example.test`);
    const headers = bearer((await login(owner.email, owner.password)).token);
    const email = `new-${randomUUID()}@example.test`;
    const invitation = await request(app).post(`/api/v1/communities/${owner.communityId}/invitations`).set(headers).send({ email, role: 'MEMBER' });
    const invitationToken = invitation.body.data.token as string;
    app = createApp(createApplicationContext({ ...config, OPEN_REGISTRATION: false }, connection.db, connection));
    const register = (body: Record<string, unknown>) => request(app).post('/api/v1/auth/register').send({ email, password: 'a-long-password', fullName: 'New Person', ...body });

    expect((await register({})).status).toBe(403);
    expect((await register({ invitationToken: 'not-a-real-token' })).status).toBe(403);
    expect((await register({ invitationToken, email: 'someone-else@example.test' })).status).toBe(403);
    expect((await register({ invitationToken })).status).toBe(201);
  });
});

describe('community creation reserved for the platform owner', () => {
  it('refuses other accounts and tells the web who may create', async () => {
    const owner = await seedMember('OWNER', `platform-${randomUUID()}@example.test`);
    const other = await seedMember('OWNER', `other-${randomUUID()}@example.test`);
    app = createApp(createApplicationContext({ ...config, PLATFORM_OWNER_EMAILS: [owner.email.toLowerCase()] }, connection.db, connection));
    const create = async (account: typeof owner) => {
      const headers = bearer((await login(account.email, account.password)).token);
      const me = await request(app).get('/api/v1/auth/me').set(headers);
      const slug = `new-${randomUUID().slice(0, 8)}`;
      const created = await request(app).post('/api/v1/communities').set(headers).send({ name: 'Baru', slug });
      return [me.body.data.canCreateCommunity, created.status];
    };

    expect(await create(other)).toEqual([false, 403]);
    expect(await create(owner)).toEqual([true, 201]);
  });
});

describe('public live emergency switch', () => {
  async function fixture() {
    const admin = await seedMember('ADMIN', `live-${randomUUID()}@example.test`);
    const headers = bearer((await login(admin.email, admin.password)).token);
    const slug = `live-${randomUUID().slice(0, 8)}`;
    const tournament = await request(app).post('/api/v1/admin/tournaments').set(headers).send({ name: 'Live', slug, communityId: admin.communityId });
    const tournamentId = tournament.body.data.id as string;
    await connection.db.update(tournaments).set({ publishedAt: new Date().toISOString() }).where(eq(tournaments.id, tournamentId));
    const category = await request(app).post(`/api/v1/admin/tournaments/${tournamentId}/categories`).set(headers).send({ name: 'Open', code: 'O', discipline: 'DOUBLES', format: 'GROUP_KNOCKOUT', configuration: DEFAULT_EXAMPLE_CONFIGURATION });
    const categoryId = category.body.data.id as string;
    const stageId = randomUUID();
    const matchId = randomUUID();
    await connection.db.insert(stages).values({ id: stageId, categoryId, sequence: 1, name: 'Groups', type: 'GROUP' });
    const groupId = randomUUID();
    await connection.db.insert(groups).values({ id: groupId, stageId, categoryId, name: 'A', displayOrder: 0 });
    await connection.db.insert(matches).values({ id: matchId, tournamentId, categoryId, stageId, groupId, roundNumber: 1, roundLabel: 'R1', matchNumber: 1, scoringRulesSnapshot: {} });
    const setMode = (body: Record<string, unknown>) => request(app).put(`/api/v1/admin/tournaments/${tournamentId}/public-live`).set(headers).send(body);
    return { headers, slug, tournamentId, matchId, setMode };
  }

  it('slows viewers down, pauses them without touching the routes, and leaves page loads alone', async () => {
    const { headers, slug, tournamentId, matchId, setMode } = await fixture();
    const live = () => request(app).get(`/api/v1/public/tournaments/${slug}/live`);

    expect((await live()).body.meta.livePollSeconds).toBeUndefined();
    expect((await request(app).get(`/api/v1/admin/tournaments/${tournamentId}/public-live`).set(headers)).body.data).toEqual({ mode: 'NORMAL', until: null, serverMode: 'NORMAL', effectiveMode: 'NORMAL' });

    const slow = await setMode({ mode: 'SLOW' });
    expect(slow.status, JSON.stringify(slow.body)).toBe(200);
    expect(slow.body.data).toMatchObject({ mode: 'SLOW', until: null, effectiveMode: 'SLOW' });
    const slowed = await live();
    expect(slowed.status).toBe(200);
    expect(slowed.body.meta.livePollSeconds).toBe(30);
    expect((await request(app).get(`/api/v1/public/matches/${matchId}?live=1`)).body.meta.livePollSeconds).toBe(30);

    const paused = await setMode({ mode: 'PAUSED', minutes: 30 });
    expect(paused.body.data.until).toEqual(expect.any(String));
    const stopped = await live();
    expect(stopped.status).toBe(503);
    expect(stopped.body.error).toMatchObject({ code: 'LIVE_PAUSED', details: { retryAfter: 60 } });
    expect(stopped.headers['retry-after']).toBe('60');
    expect((await request(app).get(`/api/v1/public/matches/${matchId}?live=1`)).status).toBe(503);
    // Opening the match page is not polling: it still works.
    expect((await request(app).get(`/api/v1/public/matches/${matchId}`)).status).toBe(200);
    // An unknown slug is still a plain 404, not a hint that it exists.
    expect((await request(app).get('/api/v1/public/tournaments/no-such-slug/live')).status).toBe(404);

    expect((await setMode({ mode: 'NORMAL', minutes: 60 })).body.data).toMatchObject({ mode: 'NORMAL', until: null });
    expect((await live()).status).toBe(200);

    const audit = await connection.db.execute(sql`select action, after_state from audit_log where entity_id = ${tournamentId} and action = 'PUBLIC_LIVE_MODE'`);
    expect(audit.length).toBe(3);
  });

  it('hides the score of a match in play from every public answer while stopped', async () => {
    const { slug, matchId, setMode } = await fixture();
    await connection.db.update(matches).set({ status: 'IN_PROGRESS', homeSetsWon: 1, revision: 7 }).where(eq(matches.id, matchId));
    await connection.db.insert(matchSets).values({ id: randomUUID(), matchId, setNumber: 1, homeScore: 15, awayScore: 9, status: 'COMPLETED', winner: 'HOME' });
    const categoryId = (await connection.db.select().from(matches).where(eq(matches.id, matchId)))[0]!.categoryId;
    const read = async () => [
      (await request(app).get(`/api/v1/public/tournaments/${slug}/schedule`)).body.data[0],
      (await request(app).get(`/api/v1/public/categories/${categoryId}/matches`)).body.data[0],
      (await request(app).get(`/api/v1/public/matches/${matchId}`)).body.data,
    ];

    await setMode({ mode: 'PAUSED' });
    for (const match of await read()) expect(match).toMatchObject({ status: 'IN_PROGRESS', scoreHidden: true, sets: [], homeSetsWon: 0, revision: 0 });

    await setMode({ mode: 'NORMAL' });
    for (const match of await read()) {
      expect(match).toMatchObject({ homeSetsWon: 1, revision: 7, sets: [expect.objectContaining({ homeScore: 15, awayScore: 9 })] });
      expect(match.scoreHidden).toBeUndefined();
    }
  });

  it('lets a CDN keep successful public answers for a few seconds, and nothing else', async () => {
    const { headers, slug, tournamentId, matchId, setMode } = await fixture();
    const live = await request(app).get(`/api/v1/public/tournaments/${slug}/live`);
    expect(live.status).toBe(200);
    expect(live.headers['cache-control']).toBe('public, max-age=0, s-maxage=3');
    // Named even for a caller that sent no Origin, so a CDN copy fetched by a monitor still works for browsers.
    expect(live.headers['access-control-allow-origin']).toBe('http://localhost:3000');
    expect(live.headers['access-control-allow-credentials']).toBe('true');
    expect(live.headers.vary).toMatch(/Origin/);
    expect((await request(app).get(`/api/v1/public/matches/${matchId}?live=1&rev=7`)).headers['cache-control']).toBe('public, max-age=0, s-maxage=3');

    expect((await request(app).get('/api/v1/public/tournaments/no-such-slug/live')).headers['cache-control']).toBe('no-store');
    await setMode({ mode: 'PAUSED' });
    const paused = await request(app).get(`/api/v1/public/tournaments/${slug}/live`);
    expect(paused.status).toBe(503);
    expect(paused.headers['cache-control']).toBe('no-store');
    // Signed-in routes are never cacheable by shared caches.
    const admin = await request(app).get(`/api/v1/admin/tournaments/${tournamentId}`).set(headers);
    expect(admin.headers['cache-control'] ?? '').not.toMatch(/public|s-maxage/);
  });

  it('goes back to normal by itself once the chosen time has passed', async () => {
    const { tournamentId, slug, setMode, headers } = await fixture();
    await setMode({ mode: 'PAUSED', minutes: 15 });
    await connection.db.update(tournaments).set({ publicLiveUntil: new Date(Date.now() - 1000).toISOString() }).where(eq(tournaments.id, tournamentId));
    app = createApp(createApplicationContext(config, connection.db, connection)); // forget the remembered setting
    expect((await request(app).get(`/api/v1/public/tournaments/${slug}/live`)).status).toBe(200);
    const state = await request(app).get(`/api/v1/admin/tournaments/${tournamentId}/public-live`).set(headers);
    expect(state.body.data).toMatchObject({ mode: 'NORMAL', until: null });
  });

  it("the server owner's switch applies to every tournament, whatever its own setting", async () => {
    const { slug, tournamentId, headers } = await fixture();
    app = createApp(createApplicationContext({ ...config, PUBLIC_LIVE_MODE: 'PAUSED' }, connection.db, connection));
    expect((await request(app).get(`/api/v1/public/tournaments/${slug}/live`)).status).toBe(503);
    expect((await request(app).get(`/api/v1/admin/tournaments/${tournamentId}/public-live`).set(headers)).body.data).toEqual({ mode: 'NORMAL', until: null, serverMode: 'PAUSED', effectiveMode: 'PAUSED' });
  });

  it('only admins of the tournament may flip it', async () => {
    const { tournamentId } = await fixture();
    const stranger = await seedMember('ADMIN', `stranger-${randomUUID()}@example.test`);
    const headers = bearer((await login(stranger.email, stranger.password)).token);
    expect((await request(app).put(`/api/v1/admin/tournaments/${tournamentId}/public-live`).set(headers).send({ mode: 'PAUSED' })).status).toBe(403);
    expect((await request(app).put(`/api/v1/admin/tournaments/${tournamentId}/public-live`).send({ mode: 'PAUSED' })).status).toBe(401);
  });
});

describe('realtime pulse (screens that ask instead of holding a connection)', () => {
  async function owner(label: string) {
    const admin = await seedMember('ADMIN', `${label}-${randomUUID()}@example.test`);
    const headers = bearer((await login(admin.email, admin.password)).token);
    const created = await request(app).post('/api/v1/admin/tournaments').set(headers).send({ name: label, slug: `${label}-${randomUUID().slice(0, 8)}`, communityId: admin.communityId });
    return { headers, tournamentId: created.body.data.id as string };
  }
  const changed = (tournamentId: string) => ({ version: 1 as const, type: 'tournament.changed' as const, tournamentId, occurredAt: new Date().toISOString() });

  it('hands each signed-in person only the changes of tournaments they may follow', async () => {
    const feed = createRealtimeFeed();
    const pulseApp = createApp(createApplicationContext(config, connection.db, connection), { realtimeFeed: feed });
    const mine = await owner('mine');
    const theirs = await owner('theirs');

    expect((await request(pulseApp).get('/api/v1/realtime/pulse')).status).toBe(401);

    const first = await request(pulseApp).get('/api/v1/realtime/pulse').set(mine.headers);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.data).toMatchObject({ seq: 0, reset: false, events: [] });
    const boot = first.body.data.boot as string;

    feed.push(changed(mine.tournamentId));
    feed.push(changed(theirs.tournamentId));
    feed.push(changed(mine.tournamentId));

    const seen = await request(pulseApp).get(`/api/v1/realtime/pulse?after=0&boot=${boot}`).set(mine.headers);
    expect(seen.body.data).toMatchObject({ seq: 3, reset: false });
    expect(seen.body.data.events.map((event: { tournamentId: string }) => event.tournamentId)).toEqual([mine.tournamentId, mine.tournamentId]);

    const other = await request(pulseApp).get(`/api/v1/realtime/pulse?after=0&boot=${boot}`).set(theirs.headers);
    expect(other.body.data.events.map((event: { tournamentId: string }) => event.tournamentId)).toEqual([theirs.tournamentId]);

    // Nothing new, then a screen from before a server restart is told to reload.
    expect((await request(pulseApp).get(`/api/v1/realtime/pulse?after=3&boot=${boot}`).set(mine.headers)).body.data).toMatchObject({ reset: false, events: [] });
    expect((await request(pulseApp).get('/api/v1/realtime/pulse?after=3&boot=old-run').set(mine.headers)).body.data).toMatchObject({ reset: true, events: [] });
    expect((await request(pulseApp).get('/api/v1/realtime/pulse?after=abc').set(mine.headers)).status).toBe(400);
  });

  it('holds an answer until a change of the asked tournament arrives (long polling), ignoring others', async () => {
    const feed = createRealtimeFeed();
    const pulseApp = createApp(createApplicationContext(config, connection.db, connection), { realtimeFeed: feed });
    const mine = await owner('wait-mine');
    const theirs = await owner('wait-theirs');
    const boot = (await request(pulseApp).get('/api/v1/realtime/pulse').set(mine.headers)).body.data.boot as string;

    const started = Date.now();
    const pending = request(pulseApp).get(`/api/v1/realtime/pulse?after=0&boot=${boot}&wait=10&tournamentId=${mine.tournamentId}`).set(mine.headers).then((answer) => answer);
    // Another tournament's change does not end the wait; this one's does, at once.
    setTimeout(() => feed.push(changed(theirs.tournamentId)), 100);
    setTimeout(() => feed.push(changed(mine.tournamentId)), 400);
    const answer = await pending;
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(answer.body.data).toMatchObject({ seq: 2, reset: false });
    expect(answer.body.data.events.map((event: { tournamentId: string }) => event.tournamentId)).toEqual([mine.tournamentId]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(350);
    expect(Date.now() - started).toBeLessThan(3_000);

    // Nothing comes: it answers empty at the end of the wait.
    const quiet = Date.now();
    const empty = await request(pulseApp).get(`/api/v1/realtime/pulse?after=2&boot=${boot}&wait=1`).set(mine.headers);
    expect(empty.body.data).toMatchObject({ seq: 2, reset: false, events: [] });
    expect(Date.now() - quiet).toBeGreaterThanOrEqual(900);
    expect((await request(pulseApp).get(`/api/v1/realtime/pulse?after=2&boot=${boot}&wait=26`).set(mine.headers)).status).toBe(400);
  });

  it('wakes a court monitor only for its court and the matches it follows', async () => {
    const feed = createRealtimeFeed();
    const pulseApp = createApp(createApplicationContext(config, connection.db, connection), { realtimeFeed: feed });
    const mine = await owner('court-mine');
    const boot = (await request(pulseApp).get('/api/v1/realtime/pulse').set(mine.headers)).body.data.boot as string;
    const scored = (matchId: string, courtId: string) => ({
      version: 1 as const, type: 'match.changed' as const, tournamentId: mine.tournamentId, categoryId: randomUUID(), matchId, revision: 1, occurredAt: new Date().toISOString(),
      score: { status: 'IN_PROGRESS' as const, courtId, homeSetsWon: 0, awaySetsWon: 0, winnerTeamId: null, updatedAt: new Date().toISOString(), sets: [] },
    });
    const [courtOne, courtTwo, followed] = [randomUUID(), randomUUID(), randomUUID()];
    feed.push(scored(randomUUID(), courtTwo)); // another court: skipped
    feed.push(scored(followed, courtTwo)); // moved away, but followed: kept
    feed.push(scored(randomUUID(), courtOne)); // this court: kept
    feed.push(changed(mine.tournamentId)); // not a match: kept
    const answer = await request(pulseApp).get(`/api/v1/realtime/pulse?after=0&boot=${boot}&tournamentId=${mine.tournamentId}&courtId=${courtOne}&matchIds=${followed}`).set(mine.headers);
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(answer.body.data.seq).toBe(4);
    expect(answer.body.data.events.map((event: { type: string; matchId?: string; score?: { courtId: string } }) => event.type === 'match.changed' ? (event.matchId === followed ? 'followed' : event.score?.courtId === courtOne ? 'court' : 'other') : 'tournament'))
      .toEqual(['followed', 'court', 'tournament']);
  });
});

describe('public live list', () => {
  it('returns every match being played, each exactly as reading it alone would, in schedule order', async () => {
    const admin = await seedMember('ADMIN', `livelist-${randomUUID()}@example.test`);
    const headers = bearer((await login(admin.email, admin.password)).token);
    const slug = `livelist-${randomUUID().slice(0, 8)}`;
    const created = await request(app).post('/api/v1/admin/tournaments').set(headers).send({ name: 'Live list', slug, communityId: admin.communityId });
    const tournamentId = created.body.data.id as string;
    await connection.db.update(tournaments).set({ publishedAt: new Date().toISOString() }).where(eq(tournaments.id, tournamentId));
    const category = await request(app).post(`/api/v1/admin/tournaments/${tournamentId}/categories`).set(headers).send({ name: 'Open', code: 'O', discipline: 'DOUBLES', format: 'GROUP_KNOCKOUT', configuration: DEFAULT_EXAMPLE_CONFIGURATION });
    const categoryId = category.body.data.id as string;
    const stageId = randomUUID();
    const groupId = randomUUID();
    await connection.db.insert(stages).values({ id: stageId, categoryId, sequence: 1, name: 'Groups', type: 'GROUP' });
    await connection.db.insert(groups).values({ id: groupId, stageId, categoryId, name: 'A', displayOrder: 0 });
    const teamIds = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await connection.db.insert(teams).values(teamIds.map((id, index) => ({ id, categoryId, displayName: `Tim ${index + 1}` })));
    const ids = { later: randomUUID(), earlier: randomUUID(), waiting: randomUUID() };
    const base = { tournamentId, categoryId, stageId, groupId, roundNumber: 1, roundLabel: 'R1', scoringRulesSnapshot: DEFAULT_EXAMPLE_CONFIGURATION.scoring ?? {} };
    await connection.db.insert(matches).values([
      { ...base, id: ids.later, matchNumber: 1, homeTeamId: teamIds[0]!, awayTeamId: teamIds[1]!, status: 'IN_PROGRESS', scheduledAt: '2026-11-26T10:00:00.000Z', startedAt: '2026-11-26T10:01:00.000Z', revision: 5 },
      { ...base, id: ids.earlier, matchNumber: 2, homeTeamId: teamIds[2]!, awayTeamId: teamIds[3]!, status: 'IN_PROGRESS', scheduledAt: '2026-11-26T09:00:00.000Z', startedAt: '2026-11-26T09:02:00.000Z', revision: 9 },
      { ...base, id: ids.waiting, matchNumber: 3, homeTeamId: teamIds[0]!, awayTeamId: teamIds[2]!, status: 'SCHEDULED', scheduledAt: '2026-11-26T11:00:00.000Z' },
    ]);
    await connection.db.insert(matchSets).values([
      { id: randomUUID(), matchId: ids.earlier, setNumber: 2, homeScore: 7, awayScore: 4 },
      { id: randomUUID(), matchId: ids.earlier, setNumber: 1, homeScore: 21, awayScore: 18, status: 'COMPLETED', winner: 'HOME' },
      { id: randomUUID(), matchId: ids.later, setNumber: 1, homeScore: 3, awayScore: 5 },
    ]);

    const live = await request(app).get(`/api/v1/public/tournaments/${slug}/live`);
    expect(live.status, JSON.stringify(live.body)).toBe(200);
    expect(live.body.data.map((match: { id: string }) => match.id)).toEqual([ids.earlier, ids.later]);
    for (const match of live.body.data) {
      const alone = await request(app).get(`/api/v1/public/matches/${match.id}`);
      expect(match).toEqual(alone.body.data);
    }
    expect(live.body.data[0].sets.map((set: { setNumber: number }) => set.setNumber)).toEqual([1, 2]);
    expect(() => matchDetailSchema.parse(live.body.data[0])).not.toThrow();
  });
});

describe('tournament logos', () => {
  it('lets admins keep up to four pictures in order, members read them, and strangers neither', async () => {
    const owner = await seedMember('ADMIN', `logos-${randomUUID()}@example.test`);
    const stranger = await seedMember('ADMIN', `logos-x-${randomUUID()}@example.test`);
    const referee = await seedUser(`logos-r-${randomUUID()}@example.test`);
    await grantMembership(owner.communityId, referee.id, 'MEMBER');
    const tournamentId = randomUUID();
    const otherId = randomUUID();
    await connection.db.insert(tournaments).values([
      { id: tournamentId, communityId: owner.communityId, slug: `logos-${tournamentId.slice(0, 8)}`, name: 'Logos', drawSeed: 1 },
      { id: otherId, communityId: owner.communityId, slug: `logos-${otherId.slice(0, 8)}`, name: 'Other', drawSeed: 1 },
    ]);
    const headers = bearer((await login(owner.email, owner.password)).token);
    const member = bearer((await login(referee.email, referee.password)).token);
    const outside = bearer((await login(stranger.email, stranger.password)).token);
    const path = `/api/v1/admin/tournaments/${tournamentId}/logos`;
    const read = `/api/v1/scorer/tournaments/${tournamentId}/logos`;
    const png = `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]).toString('base64')}`;
    const add = (name: string, dataUrl = png) => request(app).post(path).set(headers).send({ name, dataUrl });

    // Not a picture, whatever it claims; nor a type that can carry script.
    expect((await add('x', `data:image/png;base64,${Buffer.from('<svg>').toString('base64')}`)).status).toBe(400);
    expect((await add('x', 'data:image/svg+xml;base64,AAAA')).status).toBe(400);
    for (const name of ['a', 'b', 'c', 'd']) expect((await add(name)).status).toBe(200);
    expect((await add('e')).status).toBe(400);

    const ids: string[] = (await request(app).get(path).set(headers)).body.data.map((item: { id: string }) => item.id);
    const reversed = [...ids].reverse();
    const ordered = await request(app).put(`${path}/order`).set(headers).send({ ids: reversed });
    expect(ordered.body.data.map((item: { name: string }) => item.name)).toEqual(['d', 'c', 'b', 'a']);
    expect((await request(app).put(`${path}/order`).set(headers).send({ ids: ids.slice(1) })).status).toBe(400);
    const removed = await request(app).delete(`${path}/${ids[3]}`).set(headers);
    expect(removed.body.data.map((item: { name: string }) => item.name)).toEqual(['c', 'b', 'a']);
    expect((await add('e')).body.data.map((item: { name: string }) => item.name)).toEqual(['c', 'b', 'a', 'e']);

    // A referee's account (the TV) reads them; only this tournament's, and no stranger does.
    const refs = await request(app).get(read).set(member);
    expect(refs.body.data.slice(0, 3)).toEqual([{ id: ids[2] }, { id: ids[1] }, { id: ids[0] }]);
    expect((await request(app).get(`${read}/${ids[0]}`).set(member)).body.data).toEqual({ id: ids[0], name: 'a', dataUrl: png });
    expect((await request(app).get(`/api/v1/scorer/tournaments/${otherId}/logos/${ids[0]}`).set(member)).status).toBe(404);
    expect((await request(app).delete(`/api/v1/admin/tournaments/${otherId}/logos/${ids[0]}`).set(headers)).status).toBe(404);
    expect((await request(app).get(read).set(outside)).status).toBe(403);
    expect((await request(app).post(path).set(member).send({ name: 'x', dataUrl: png })).status).toBe(403);
    expect((await request(app).post(path).send({ name: 'x', dataUrl: png })).status).toBe(401);
  });
});

describe('shuttles', () => {
  it('counts shuttles from the court phone, lets the desk validate them, and bills the excess with payments', async () => {
    const owner = await seedMember('OWNER', 'shuttle-owner@example.test');
    const { token } = await login(owner.email, owner.password);
    const tournamentId = randomUUID();
    const categoryId = randomUUID();
    const stageId = randomUUID();
    const groupId = randomUUID();
    const [teamA, teamB, teamC] = [randomUUID(), randomUUID(), randomUUID()];
    await connection.db.insert(tournaments).values({ id: tournamentId, communityId: owner.communityId, slug: 'shuttle-test', name: 'Shuttle Test', drawSeed: 1 });
    await connection.db.insert(tournamentCategories).values({ id: categoryId, tournamentId, name: 'Singles', code: 'S', discipline: 'SINGLES', format: 'GROUP_KNOCKOUT' });
    await connection.db.insert(teams).values([
      { id: teamA, categoryId, displayName: 'A' },
      { id: teamB, categoryId, displayName: 'B' },
      { id: teamC, categoryId, displayName: 'C' },
    ]);
    await connection.db.insert(stages).values({ id: stageId, categoryId, sequence: 1, name: 'Groups', type: 'GROUP' });
    await connection.db.insert(groups).values({ id: groupId, stageId, categoryId, name: 'A', displayOrder: 0 });
    const [finished, live, walkover] = [randomUUID(), randomUUID(), randomUUID()];
    const base = { tournamentId, categoryId, stageId, groupId, roundNumber: 1, roundLabel: 'Round 1', scoringRulesSnapshot: DEFAULT_EXAMPLE_CONFIGURATION.scoring };
    await connection.db.insert(matches).values([
      { ...base, id: finished, matchNumber: 1, homeTeamId: teamA, awayTeamId: teamB, status: 'COMPLETED', resultType: 'NORMAL', winnerTeamId: teamA, homeSetsWon: 2, shuttlesUsed: 3, completedAt: '2026-10-01T09:00:00.000Z' },
      { ...base, id: live, matchNumber: 2, homeTeamId: teamA, awayTeamId: teamC, status: 'IN_PROGRESS' },
      { ...base, id: walkover, matchNumber: 3, homeTeamId: teamB, awayTeamId: teamC, status: 'COMPLETED', resultType: 'WALKOVER', winnerTeamId: teamB, walkoverAgainstTeamId: teamC, completedAt: '2026-10-01T09:30:00.000Z' },
    ]);
    const admin = (path: string) => `/api/v1/admin${path}`;

    // Off until the organiser sets the rules.
    const off = await request(app).get(`/api/v1/scorer/matches/${live}/shuttles`).set(bearer(token));
    expect(off.body.data).toMatchObject({ enabled: false, used: 1 });
    const rules = await request(app).put(admin(`/tournaments/${tournamentId}/shuttles/rules`)).set(bearer(token)).send({ rules: { freePerMatch: 2, pricePerShuttle: 10_000, billing: 'SPLIT' } });
    expect(rules.status).toBe(200);

    // The phone counts the running match: a total, never below the first shuttle.
    const counted = await request(app).put(`/api/v1/scorer/matches/${live}/shuttles`).set(bearer(token)).send({ count: 4 });
    expect(counted.body.data).toMatchObject({ enabled: true, used: 4, freePerMatch: 2, verified: false });
    expect((await request(app).put(`/api/v1/scorer/matches/${live}/shuttles`).set(bearer(token)).send({ count: 0 })).body.data.used).toBe(1);

    let report = (await request(app).get(admin(`/tournaments/${tournamentId}/shuttles`)).set(bearer(token))).body.data;
    expect(report.matches.find((row: { matchId: string }) => row.matchId === finished)).toMatchObject({ used: 3, excess: 1, homeCharge: 5000, awayCharge: 5000, verified: false });
    expect(report.matches.find((row: { matchId: string }) => row.matchId === walkover)).toMatchObject({ used: 0, homeCharge: 0, awayCharge: 0 });
    // Only finished matches are billed; the walkover is not a match played.
    expect(report.teams.find((row: { teamId: string }) => row.teamId === teamA)).toMatchObject({ matches: 1, shuttles: 3, excessShare: 0.5, charge: 5000, balance: 5000, unverified: 1 });
    expect(report.teams.find((row: { teamId: string }) => row.teamId === teamC)).toBeUndefined();

    // The desk corrects and validates the count: the phone can no longer change it.
    const verified = await request(app).put(admin(`/matches/${finished}/shuttles`)).set(bearer(token)).send({ count: 5 });
    expect(verified.status).toBe(200);
    const locked = await request(app).put(`/api/v1/scorer/matches/${finished}/shuttles`).set(bearer(token)).send({ count: 2 });
    expect(locked.status).toBe(409);
    expect((await request(app).put(admin(`/matches/${live}/shuttles`)).set(bearer(token)).send({ count: 2 })).status).toBe(409);

    const paid = await request(app).post(admin(`/tournaments/${tournamentId}/shuttles/payments`)).set(bearer(token)).send({ teamId: teamA, amount: 15_000, note: 'Tunai' });
    expect(paid.status).toBe(201);
    report = (await request(app).get(admin(`/tournaments/${tournamentId}/shuttles`)).set(bearer(token))).body.data;
    expect(report.teams.find((row: { teamId: string }) => row.teamId === teamA)).toMatchObject({ excessShare: 1.5, charge: 15_000, paid: 15_000, balance: 0, unverified: 0 });

    // The loser pays: all three paid shuttles go to B.
    await request(app).put(admin(`/tournaments/${tournamentId}/shuttles/rules`)).set(bearer(token)).send({ rules: { freePerMatch: 2, pricePerShuttle: 10_000, billing: 'LOSER' } });
    report = (await request(app).get(admin(`/tournaments/${tournamentId}/shuttles`)).set(bearer(token))).body.data;
    expect(report.teams.find((row: { teamId: string }) => row.teamId === teamB)).toMatchObject({ excessShare: 3, charge: 30_000 });
    expect(report.teams.find((row: { teamId: string }) => row.teamId === teamA)).toMatchObject({ charge: 0, balance: -15_000 });

    // A category of its own: five free shuttles, nothing to pay.
    await request(app).put(admin(`/categories/${categoryId}/shuttles/rules`)).set(bearer(token)).send({ override: { freePerMatch: 5, pricePerShuttle: 10_000 } });
    await request(app).delete(admin(`/tournaments/${tournamentId}/shuttles/payments/${paid.body.data.id}`)).set(bearer(token));
    report = (await request(app).get(admin(`/tournaments/${tournamentId}/shuttles`)).set(bearer(token))).body.data;
    expect(report.categories[0].override).toEqual({ freePerMatch: 5, pricePerShuttle: 10_000 });
    expect(report.teams.every((row: { charge: number; paid: number }) => row.charge === 0 && row.paid === 0)).toBe(true);
    expect(report.payments).toEqual([]);
  });

  it('empties the recap after a test run (counts, validations, payments), and "Kosongkan hasil" takes a match\'s shuttles with it', async () => {
    const owner = await seedMember('OWNER', `shuttle-reset-${randomUUID()}@example.test`);
    const headers = bearer((await login(owner.email, owner.password)).token);
    const tournamentId = randomUUID();
    const categoryId = randomUUID();
    const stageId = randomUUID();
    const groupId = randomUUID();
    const [teamA, teamB] = [randomUUID(), randomUUID()];
    await connection.db.insert(tournaments).values({ id: tournamentId, communityId: owner.communityId, slug: `shuttle-reset-${tournamentId.slice(0, 8)}`, name: 'Reset Test', drawSeed: 1, shuttleRules: { freePerMatch: 2, pricePerShuttle: 10_000, billing: 'SPLIT' } });
    await connection.db.insert(tournamentCategories).values({ id: categoryId, tournamentId, name: 'Singles', code: 'S', discipline: 'SINGLES', format: 'GROUP_KNOCKOUT', scheduleSource: 'IMPORT' });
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
    await connection.db.insert(teams).values([{ id: teamA, categoryId, displayName: 'A' }, { id: teamB, categoryId, displayName: 'B' }]);
    await connection.db.insert(stages).values({ id: stageId, categoryId, sequence: 1, name: 'Jadwal impor', type: 'GROUP' });
    await connection.db.insert(groups).values({ id: groupId, stageId, categoryId, name: 'A', displayOrder: 0 });
    const [first, second] = [randomUUID(), randomUUID()];
    const base = { tournamentId, categoryId, stageId, groupId, roundNumber: 1, roundLabel: 'Round 1', scoringRulesSnapshot: DEFAULT_EXAMPLE_CONFIGURATION.scoring, homeTeamId: teamA, awayTeamId: teamB, status: 'COMPLETED' as const, resultType: 'NORMAL' as const, winnerTeamId: teamA, homeSetsWon: 2, startedAt: '2026-10-01T08:30:00.000Z', completedAt: '2026-10-01T09:00:00.000Z' };
    await connection.db.insert(matches).values([
      { ...base, id: first, matchNumber: 1, externalRef: 'S#1', shuttlesUsed: 4, shuttlesVerifiedAt: '2026-10-01T09:05:00.000Z' },
      { ...base, id: second, matchNumber: 2, externalRef: 'S#2', shuttlesUsed: 5 },
    ]);
    const admin = (path: string) => `/api/v1/admin${path}`;
    expect((await request(app).post(admin(`/tournaments/${tournamentId}/shuttles/payments`)).set(headers).send({ teamId: teamA, amount: 20_000 })).status).toBe(201);

    // "Kosongkan hasil" on one match: back to not played, and its shuttles with it.
    const cleared = await request(app).post(admin(`/matches/${first}/reset-result`)).set(headers).send({ reason: 'Uji coba' });
    expect(cleared.status, JSON.stringify(cleared.body)).toBe(200);
    const [afterReset] = await connection.db.select().from(matches).where(eq(matches.id, first));
    expect(afterReset).toMatchObject({ status: 'SCHEDULED', shuttlesUsed: 0, shuttlesVerifiedAt: null, shuttlesVerifiedBy: null });

    // "Kosongkan rekap kok": every count and payment gone; results and rules stay.
    const reset = await request(app).post(admin(`/tournaments/${tournamentId}/shuttles/reset`)).set(headers).send({ reason: 'Selesai uji coba' });
    expect(reset.status, JSON.stringify(reset.body)).toBe(200);
    expect(reset.body.data).toEqual({ matches: 2, paymentsDeleted: 1 });
    const [kept] = await connection.db.select().from(matches).where(eq(matches.id, second));
    expect(kept).toMatchObject({ status: 'COMPLETED', winnerTeamId: teamA, shuttlesUsed: 0, shuttlesVerifiedAt: null });
    const report = (await request(app).get(admin(`/tournaments/${tournamentId}/shuttles`)).set(headers)).body.data;
    expect(report.rules).toEqual({ freePerMatch: 2, pricePerShuttle: 10_000, billing: 'SPLIT' });
    expect(report.payments).toEqual([]);
    const audit = await connection.db.execute(sql`select reason from audit_log where entity_id = ${tournamentId} and action = 'SHUTTLE_RESET'`);
    expect(audit.map((row) => row.reason)).toEqual(['Selesai uji coba']);
    // A reason is required, as for every other erase.
    expect((await request(app).post(admin(`/tournaments/${tournamentId}/shuttles/reset`)).set(headers).send({})).status).toBe(400);
    // How many people have the public pages open (none here: no realtime server in this app).
    const viewers = await request(app).get(admin(`/tournaments/${tournamentId}/viewers`)).set(headers);
    expect([viewers.status, viewers.body.data]).toEqual([200, { count: 0 }]);
    expect((await request(app).get(admin(`/tournaments/${tournamentId}/viewers`))).status).toBe(401);
  });
});

/**
 * Rehearsal of the event this feature was built for: 24 squads of three (levels B, C, D), a relay of
 * four segments to 15 points each (60 in all) with three doubles segments and a three-a-side last one,
 * six groups of four, and the six group winners with the two best runners-up into a bracket of eight
 * (36 + 7 = 43 matches). Results are fixed from the squads' numbers so every answer can be computed here.
 */
describe('event rehearsal: relay 4 x 15, 24 squads, 6 groups, bracket of 8', { timeout: 900_000 }, () => {
  const LEVELS = ['B', 'C', 'D'];
  const PAIRS = [[0, 1], [1, 2], [0, 2]];

  it('runs from registration to a champion', async () => {
    const owner = await seedMember('OWNER', 'rehearsal-owner@example.test');
    const auth = bearer((await login(owner.email, owner.password)).token);
    const send = async (path: string, body: object) => {
      const response = await request(app).post(`/api/v1/admin/${path}`).set(auth).send(body);
      expect(response.status, `${path}: ${JSON.stringify(response.body)}`).toBeLessThan(300);
      return response.body.data;
    };
    const base = DEFAULT_EXAMPLE_CONFIGURATION;
    const configuration = {
      ...base,
      groupStage: { ...base.groupStage, groupCount: 6, teamsPerGroup: 4, groupSizePolicy: 'STRICT' as const },
      qualification: { ...base.qualification, topNPerGroup: 1, includeBestThirds: true, bestThirdCount: 2, bestThirdComparison: ['WINS', 'POINT_DIFFERENCE', 'POINTS_FOR'] },
    };
    const tournament = await send('tournaments', { name: 'Rehearsal Cup', slug: 'rehearsal-cup', communityId: owner.communityId });
    const category = await send(`tournaments/${tournament.id}/categories`, {
      name: 'Beregu Estafet', code: 'EST', discipline: 'DOUBLES', competitionMode: 'TEAM', teamMatchFormat: 'RELAY',
      rosterSize: 3, rosterMaxSize: 3, minTeams: 2, maxTeams: 24,
      relayCheckpoints: [15, 30, 45, 60],
      relaySegments: [{ discipline: 'DOUBLES' }, { discipline: 'DOUBLES' }, { discipline: 'DOUBLES' }, { discipline: 'TRIPLES' }],
      configuration,
    });
    const categoryId = category.id as string;
    expect(category.relaySegments).toHaveLength(4);

    // 24 squads, one player of each level in every squad. Squad number = strength: the lower number always wins.
    const strength = new Map<string, number>();
    for (let squad = 0; squad < 24; squad++) {
      const playerIds: string[] = [];
      for (const level of LEVELS) playerIds.push((await send('players', { fullName: `Squad ${squad} ${level}`, communityId: owner.communityId, gradeLabel: level })).id as string);
      const team = await send(`categories/${categoryId}/teams`, { displayName: `Squad ${String(squad).padStart(2, '0')}`, playerIds });
      strength.set(team.id as string, squad);
    }
    expect(strength.size).toBe(24);
    await send(`tournaments/${tournament.id}/publish`, {});
    const planned = await send(`categories/${categoryId}/stages`, {}) as Array<{ id: string; type: string }>;
    const groupStage = planned.find((stage) => stage.type === 'GROUP')!;
    const knockoutStage = planned.find((stage) => stage.type === 'KNOCKOUT')!;

    const activated = await send(`stages/${groupStage.id}/activate`, { drawSeed: 2027 });
    expect(activated.draw.groups).toHaveLength(6);
    for (const group of activated.draw.groups) expect(group.members).toHaveLength(4);

    const listMatches = async () => (await request(app).get(`/api/v1/admin/matches?categoryId=${categoryId}`).set(auth).expect(200)).body.data as MatchDetail[];
    const groupMatches = (await listMatches()).filter((match) => match.stageId === groupStage.id);
    expect(groupMatches).toHaveLength(36);
    expect(groupMatches.every((match) => match.kind === 'SINGLE' && match.relay?.state.configuration.checkpoints.join() === '15,30,45,60')).toBe(true);
    expect(groupMatches[0]!.relay!.state.configuration.segments).toEqual([{ discipline: 'DOUBLES' }, { discipline: 'DOUBLES' }, { discipline: 'DOUBLES' }, { discipline: 'TRIPLES' }]);

    // Plays one relay to its end: the stronger squad reaches 60, the other finishes on `loser` points.
    const results = new Map<string, { wins: number; pointsFor: number; pointsAgainst: number }>();
    const tally = (teamId: string, won: boolean, pointsFor: number, pointsAgainst: number) => {
      const row = results.get(teamId) ?? { wins: 0, pointsFor: 0, pointsAgainst: 0 };
      results.set(teamId, { wins: row.wins + (won ? 1 : 0), pointsFor: row.pointsFor + pointsFor, pointsAgainst: row.pointsAgainst + pointsAgainst });
    };
    let played = 0;
    async function playRelay(row: MatchDetail) {
      // One account does all the scoring here, far faster than a real night; a fresh app resets the per-minute limit.
      if (played++ % 4 === 0) app = createApp(createApplicationContext(config, connection.db, connection));
      const homeStrength = strength.get(row.homeTeamId!)!;
      const awayStrength = strength.get(row.awayTeamId!)!;
      const homeWins = homeStrength < awayStrength;
      const [winner, loser] = homeWins ? [homeStrength, awayStrength] : [awayStrength, homeStrength];
      const loserTotal = 20 + ((winner * 13 + loser * 7) % 39);
      let match = await details(auth, row.id);
      const { home, away } = match.relay!.rosters;
      expect(home.map((player) => player.gradeLabel).sort()).toEqual(LEVELS);
      expect(away.map((player) => player.gradeLabel).sort()).toEqual(LEVELS);
      for (let segment = 1; segment <= 4; segment++) {
        const pick = (squad: typeof home) => segment === 4 ? squad.map((player) => player.id) : PAIRS[segment - 1]!.map((index) => squad[index]!.id);
        match = await play(auth, match, { type: 'START_SEGMENT', homeLineup: pick(home), awayLineup: pick(away) });
        const checkpoint = segment * 15;
        const behind = Math.floor((loserTotal * segment) / 4);
        match = await play(auth, match, { type: 'CORRECT_SCORE', segmentNumber: segment, homeScore: homeWins ? checkpoint : behind, awayScore: homeWins ? behind : checkpoint });
      }
      expect(match.relay!.state.segments.map((segment) => segment.homeLineup.length)).toEqual([2, 2, 2, 3]);
      expect(match.relay!.state.segments.map((segment) => segment.awayLineup.length)).toEqual([2, 2, 2, 3]);
      expect(match).toMatchObject({ status: 'COMPLETED', winnerTeamId: homeWins ? row.homeTeamId : row.awayTeamId });
      expect(match.relay).toMatchObject({ homeScore: homeWins ? 60 : loserTotal, awayScore: homeWins ? loserTotal : 60 });
      return { winnerTeamId: match.winnerTeamId!, loserTeamId: homeWins ? row.awayTeamId! : row.homeTeamId!, loserTotal };
    }

    const groupOf = new Map<string, string>();
    for (const row of groupMatches) {
      groupOf.set(row.homeTeamId!, row.groupId!);
      groupOf.set(row.awayTeamId!, row.groupId!);
      const outcome = await playRelay(row);
      tally(outcome.winnerTeamId, true, 60, outcome.loserTotal);
      tally(outcome.loserTeamId, false, outcome.loserTotal, 60);
    }
    expect((await listMatches()).filter((match) => match.stageId === groupStage.id && match.status === 'COMPLETED')).toHaveLength(36);

    // The answer, worked out from the results above: group winners, then the two best runners-up.
    const squadsOf = (groupId: string) => [...groupOf].filter(([, group]) => group === groupId).map(([teamId]) => teamId).sort((a, b) => strength.get(a)! - strength.get(b)!);
    const groups = [...new Set(groupOf.values())];
    expect(groups).toHaveLength(6);
    const winners = groups.map((groupId) => squadsOf(groupId)[0]!);
    const runnersUp = groups.map((groupId) => squadsOf(groupId)[1]!).sort((a, b) => {
      const [x, y] = [results.get(a)!, results.get(b)!];
      return (y.wins - x.wins) || ((y.pointsFor - y.pointsAgainst) - (x.pointsFor - x.pointsAgainst)) || (y.pointsFor - x.pointsFor);
    });
    const margin = (teamId: string) => results.get(teamId)!.pointsFor - results.get(teamId)!.pointsAgainst;
    // The cut must not hang on a tie, or this rehearsal would prove nothing about who goes through.
    expect(margin(runnersUp[1]!)).not.toBe(margin(runnersUp[2]!));
    const expectedBestRunnersUp = runnersUp.slice(0, 2);

    const qualification = (await request(app).get(`/api/v1/admin/categories/${categoryId}/qualification`).set(auth).expect(200)).body.data;
    expect(qualification.status).toBe('RESOLVED');
    expect(qualification.qualifiers).toHaveLength(8);
    const direct = qualification.qualifiers.filter((qualifier: { viaBestThird: boolean }) => !qualifier.viaBestThird);
    const wild = qualification.qualifiers.filter((qualifier: { viaBestThird: boolean }) => qualifier.viaBestThird);
    expect(direct.map((qualifier: { teamId: string }) => qualifier.teamId).sort()).toEqual([...winners].sort());
    expect(wild.map((qualifier: { teamId: string }) => qualifier.teamId).sort()).toEqual([...expectedBestRunnersUp].sort());
    expect(wild.every((qualifier: { groupRank: number }) => qualifier.groupRank === 2)).toBe(true);

    await send(`stages/${groupStage.id}/complete`, {});
    await send(`stages/${knockoutStage.id}/activate`, {});
    await send(`stages/${knockoutStage.id}/bracket/generate`, {});
    const bracketMatches = (await listMatches()).filter((match) => match.stageId === knockoutStage.id);
    // Four quarter-finals, two semi-finals and the final.
    expect(bracketMatches).toHaveLength(7);
    expect(bracketMatches.every((match) => match.kind === 'SINGLE' && match.relay?.state.configuration.segments?.at(-1)?.discipline === 'TRIPLES')).toBe(true);

    for (let pass = 0; pass < 6; pass++) {
      const open = (await listMatches()).filter((match) => match.stageId === knockoutStage.id && match.homeTeamId && match.awayTeamId && !['COMPLETED', 'CANCELLED'].includes(match.status));
      if (open.length === 0) break;
      for (const row of open) await playRelay(row);
    }
    const finished = (await listMatches()).filter((match) => match.stageId === knockoutStage.id);
    expect(finished.filter((match) => match.status === 'COMPLETED')).toHaveLength(7);
    expect((await listMatches()).filter((match) => match.status === 'COMPLETED')).toHaveLength(43);

    // The strongest of the eight takes the title, since the lower number always wins.
    const strongest = [...winners, ...expectedBestRunnersUp].sort((a, b) => strength.get(a)! - strength.get(b)!);
    const champion = (await request(app).get(`/api/v1/public/categories/${categoryId}/champion`).expect(200)).body.data;
    expect(champion.championTeamId).toBe(strongest[0]);
    expect(champion.runnerUpTeamId).toBe(strongest[1]);
    expect(await connection.db.select().from(matchSets)).toHaveLength(0);
  });
  // Found by this rehearsal: the setting only draws the slots; no fixture is made and the semi-final losers are not moved into them.
  it.todo('plays a match for third place when the bracket is set up with one');
});
