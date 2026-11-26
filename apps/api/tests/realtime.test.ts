import { createServer, type Server as HttpServer } from 'node:http';

import type { RealtimeSubscription, RealtimeSubscriptionAck } from '@tournament/contracts';
import { communityMemberships, matchSets, tournaments as tournamentsTable } from '@tournament/database';
import { io as createClient, type Socket } from 'socket.io-client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AuthService } from '../src/application/auth-service.js';
import type { ApplicationContext } from '../src/application/context.js';
import { createTournamentService } from '../src/application/tournament-service.js';
import type { ApiConfig } from '../src/config.js';
import { createRealtimeFeed } from '../src/realtime/feed.js';
import { createRealtimeServer, createSocketRealtimePublisher, type RealtimeServer } from '../src/realtime/server.js';

const config: ApiConfig = {
  NODE_ENV: 'test', HOST: '127.0.0.1', PORT: 3001, DATABASE_URL: 'postgres://test:test@localhost/test',
  JWT_SECRET: 'test-secret-that-is-longer-than-thirty-two-characters', ACCESS_TOKEN_TTL_SECONDS: 900,
  REFRESH_TOKEN_TTL_SECONDS: 3600, COMMUNITY_INVITATION_TTL_SECONDS: 604_800,
  CORS_ORIGIN: 'http://localhost:3001', SOCKET_PATH: '/socket.io', COOKIE_SECURE: false, TRUST_PROXY: false, PUBLIC_RATE_LIMIT_PER_MINUTE: 120, PUBLIC_LIVE_MODE: 'NORMAL', MIGRATE_ON_START: false,
};

const COMMUNITY_ID = 'community-1';
const OTHER_COMMUNITY_ID = 'community-2';
const ADMIN_USER_ID = 'admin-1';

const tournamentRows = new Map([
  ['published', { id: 'published', publishedAt: '2026-09-24T10:00:00.000Z' }],
  ['private', { id: 'private', publishedAt: null }],
  ['private-other-community', { id: 'private-other-community', publishedAt: null }],
]);
// Maps a fixture tournament id to the community it belongs to, so the `select` mock below
// can answer "does ADMIN_USER_ID's ADMIN membership in COMMUNITY_ID cover this tournament" —
// `private-other-community` deliberately belongs to a community the fixture admin has no
// membership in at all, to exercise cross-tenant realtime isolation (MC-8).
const tournamentCommunity = new Map([
  ['published', COMMUNITY_ID],
  ['private', COMMUNITY_ID],
  ['private-other-community', OTHER_COMMUNITY_ID],
]);
const categoryRows = new Map([
  ['category-1', { id: 'category-1', tournamentId: 'published' }],
  ['category-2', { id: 'category-2', tournamentId: 'published' }],
]);
const matchRows = new Map([
  ['match-1', { id: 'match-1', tournamentId: 'published', categoryId: 'category-1', courtId: 'court-1', assignedScorerId: null, revision: 7, status: 'IN_PROGRESS', homeSetsWon: 1, awaySetsWon: 0, winnerTeamId: null, updatedAt: '2026-09-24T09:59:00.000Z' }],
  ['match-2', { id: 'match-2', tournamentId: 'published', categoryId: 'category-2', courtId: null, assignedScorerId: null, revision: 1 }],
]);

function context(): ApplicationContext {
  const db = {
    query: {
      tournaments: { findFirst: vi.fn(() => {
        const ownerId = matchRows.get(currentLookupId)?.tournamentId ?? categoryRows.get(currentLookupId)?.tournamentId ?? currentLookupId;
        return Promise.resolve(tournamentRows.get(ownerId));
      }) },
      tournamentCategories: { findFirst: vi.fn(() => Promise.resolve(categoryRows.get(currentLookupId))) },
      matches: { findFirst: vi.fn(() => Promise.resolve(matchRows.get(currentLookupId))) },
    },
    // Minimal stand-in for `tenant-access.ts`'s `resolveCommunityId`/`getMembershipRole`,
    // which `canSubscribe`'s community-admin bypass calls via `db.select(...).from(...)`.
    // Every tournament resolves to the one fixture community, and the only authenticated
    // principal this test suite ever produces (`ADMIN_USER_ID`, via the `auth.authenticate`
    // mock below) is that community's `ADMIN` — enough to exercise the admin-bypass path.
    select: vi.fn(() => ({
      from: (table: unknown) => ({
        where: () => ({
          // The games a match.changed event carries with it.
          orderBy: () => Promise.resolve(table === matchSets
            ? [{ setNumber: 1, homeScore: 21, awayScore: 15, status: 'COMPLETED', serviceState: null }, { setNumber: 2, homeScore: 6, awayScore: 4, status: 'IN_PROGRESS', serviceState: { side: 'AWAY', playerIndex: 0, homeRight: 0, awayRight: 0 } }]
            : []),
          limit: () => {
            const communityId = tournamentCommunity.get(currentLookupId) ?? COMMUNITY_ID;
            if (table === tournamentsTable) return Promise.resolve([{ communityId }]);
            if (table === communityMemberships) return Promise.resolve(communityId === COMMUNITY_ID ? [{ role: 'ADMIN' }] : []);
            return Promise.resolve([]);
          },
        }),
      }),
    })),
  };
  return {
    config,
    db: db as unknown as ApplicationContext['db'],
    id: () => 'id',
    now: () => new Date('2026-09-24T10:00:00.000Z'),
    realtime: { tournamentChanged: async () => undefined, categoryChanged: async () => undefined, matchChanged: async () => undefined },
  };
}

let currentLookupId = '';
let httpServer: HttpServer | undefined;
let ioServer: RealtimeServer | undefined;
const clients: Socket[] = [];

async function runtime() {
  const application = context();
  const auth = {
    authenticate: vi.fn(async (token: string) => {
      if (token !== 'admin-token') throw new Error('UNAUTHORIZED');
      return { id: ADMIN_USER_ID, email: 'admin@example.test' };
    }),
  } as unknown as AuthService;
  httpServer = createServer();
  ioServer = createRealtimeServer(application, auth);
  ioServer.attach(httpServer);
  await new Promise<void>((resolve) => httpServer!.listen(0, '127.0.0.1', resolve));
  const address = httpServer.address();
  if (address === null || typeof address === 'string') throw new Error('Test server did not bind');
  return { application, url: `http://127.0.0.1:${address.port}` };
}

function connect(url: string, accessToken?: string): Promise<Socket> {
  const client = createClient(url, { path: config.SOCKET_PATH, forceNew: true, reconnection: false, auth: accessToken === undefined ? {} : { accessToken } });
  clients.push(client);
  return new Promise((resolve, reject) => {
    client.once('connect', () => resolve(client));
    client.once('connect_error', reject);
  });
}

function subscribe(client: Socket, subscription: RealtimeSubscription): Promise<RealtimeSubscriptionAck> {
  return new Promise((resolve) => client.emit('room:subscribe', subscription, resolve));
}

afterEach(async () => {
  for (const client of clients.splice(0)) client.disconnect();
  ioServer?.close();
  if (httpServer?.listening) await new Promise<void>((resolve) => httpServer!.close(() => resolve()));
  ioServer = undefined;
  httpServer = undefined;
  currentLookupId = '';
});

describe('realtime server', () => {
  it('allows anonymous subscriptions only for published tournaments', async () => {
    const { url } = await runtime();
    const client = await connect(url);
    currentLookupId = 'published';
    await expect(subscribe(client, { scope: 'TOURNAMENT', id: 'published' })).resolves.toEqual({ ok: true });
    currentLookupId = 'private';
    await expect(subscribe(client, { scope: 'TOURNAMENT', id: 'private' })).resolves.toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
  });

  it('authenticates protected clients and rejects invalid supplied tokens', async () => {
    const { url } = await runtime();
    const admin = await connect(url, 'admin-token');
    currentLookupId = 'private';
    await expect(subscribe(admin, { scope: 'TOURNAMENT', id: 'private' })).resolves.toEqual({ ok: true });
    await expect(connect(url, 'bad-token')).rejects.toThrow('UNAUTHORIZED');
  });

  it('does not let a community admin subscribe to a private tournament in a different community (MC-8)', async () => {
    const { url } = await runtime();
    const admin = await connect(url, 'admin-token');
    currentLookupId = 'private-other-community';
    await expect(subscribe(admin, { scope: 'TOURNAMENT', id: 'private-other-community' })).resolves.toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
  });

  it('isolates rooms and publishes committed match identity with revision', async () => {
    const { application, url } = await runtime();
    const first = await connect(url);
    const second = await connect(url);
    currentLookupId = 'match-1';
    await subscribe(first, { scope: 'MATCH', id: 'match-1' });
    currentLookupId = 'match-2';
    await subscribe(second, { scope: 'MATCH', id: 'match-2' });
    const received = vi.fn();
    const isolated = vi.fn();
    first.on('resource:changed', received);
    second.on('resource:changed', isolated);
    currentLookupId = 'match-1';
    const feed = createRealtimeFeed({ boot: 'test' });
    await createSocketRealtimePublisher(ioServer!, application, feed).matchChanged('match-1');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(received).toHaveBeenCalledWith(expect.objectContaining({ matchId: 'match-1', revision: 7 }));
    // The same event is kept for screens that ask for changes instead of holding a connection.
    expect(feed.since(0, 'test').events).toEqual([expect.objectContaining({ type: 'match.changed', matchId: 'match-1', revision: 7 })]);
    // The score rides along, so screens need not ask for the match again.
    expect(received.mock.calls[0]![0].score).toEqual({
      status: 'IN_PROGRESS', courtId: 'court-1', homeSetsWon: 1, awaySetsWon: 0, winnerTeamId: null,
      updatedAt: '2026-09-24T09:59:00.000Z',
      sets: [{ setNumber: 1, homeScore: 21, awayScore: 15, status: 'COMPLETED', serviceState: null }, { setNumber: 2, homeScore: 6, awayScore: 4, status: 'IN_PROGRESS', serviceState: { side: 'AWAY', playerIndex: 0, homeRight: 0, awayRight: 0 } }],
    });
    expect(isolated).not.toHaveBeenCalled();
  });
});

describe('post-commit publication', () => {
  it('does not publish when the transaction rolls back', async () => {
    const tournamentChanged = vi.fn(async () => undefined);
    const application = {
      ...context(),
      db: { transaction: vi.fn(async () => { throw new Error('rolled back'); }) } as unknown as ApplicationContext['db'],
      realtime: {
        tournamentChanged,
        categoryChanged: vi.fn(async () => undefined),
        matchChanged: vi.fn(async () => undefined),
      },
    };
    const service = createTournamentService(application);
    await expect(service.createTournament(
      { communityId: COMMUNITY_ID, name: 'Rollback Open', slug: 'rollback-open', timezone: 'Asia/Makassar' },
      { id: ADMIN_USER_ID, email: 'admin@example.test' },
    )).rejects.toThrow('rolled back');
    expect(tournamentChanged).not.toHaveBeenCalled();
  });
});
