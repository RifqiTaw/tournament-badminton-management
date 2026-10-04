import { randomUUID } from 'node:crypto';

import {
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
import { bracketViewSchema, matchDetailSchema } from '@tournament/contracts';
import { DEFAULT_EXAMPLE_CONFIGURATION } from '@tournament/domain';
import argon2 from 'argon2';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.js';
import { createApplicationContext } from '../../src/application/context.js';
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
