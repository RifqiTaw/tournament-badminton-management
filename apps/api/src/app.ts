import { sql } from 'drizzle-orm';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';

import type { ApplicationContext } from './application/context.js';
import { createAuthService } from './application/auth-service.js';
import { createCommunityService } from './application/community-service.js';
import { createMatchService } from './application/match-service.js';
import { createPlayerDirectoryService } from './application/player-directory-service.js';
import { createRegistrationService } from './application/registration-service.js';
import { createStageService } from './application/stage-service.js';
import { createStandingsService } from './application/standings-service.js';
import { createTmsSyncService } from './application/tms-sync-service.js';
import { createTournamentService } from './application/tournament-service.js';
import { createUserService } from './application/user-service.js';
import { success } from './http/responses.js';
import { createTmsClient, type TmsClient } from './integrations/tms-client.js';
import { authenticate } from './middleware/auth.js';
import { errorHandler, notFoundHandler } from './middleware/error-handler.js';
import { requestContext } from './middleware/request-context.js';
import { createPublicLiveService } from './application/public-live-service.js';
import { createRealtimeFeed, type RealtimeFeed } from './realtime/feed.js';
import { createViewerCounter, type ViewerCounter } from './realtime/viewers.js';
import { realtimeRoutes } from './routes/v1/realtime.js';
import { publicCacheControl } from './middleware/public-cache-control.js';
import { rateLimit } from './middleware/rate-limit.js';
import type { PublicCache } from './middleware/public-cache.js';
import { adminRoutes } from './routes/v1/admin.js';
import { authRoutes } from './routes/v1/auth.js';
import { communityRoutes } from './routes/v1/communities.js';
import { invitationRoutes } from './routes/v1/invitations.js';
import { publicRoutes } from './routes/v1/public.js';
import { rallyLogRoutes } from './routes/v1/rally-logs.js';
import { scorerRoutes } from './routes/v1/scorer.js';
import { statusRoutes } from './routes/v1/status.js';
import { createStatusService } from './application/status-service.js';
import { createShuttleService } from './application/shuttle-service.js';
import { createTournamentLogoService } from './application/tournament-logo-service.js';

export interface AppOptions {
  /** Overrides the TMS client built from TMS_API_BASE_URL / TMS_API_PASSKEY (tests pass a fake; null disables). */
  readonly tmsClient?: TmsClient | null;
  /** Short memory for the public GET endpoints; off when omitted (tests). */
  readonly publicCache?: PublicCache;
  /** Recent change events; the realtime publisher fills it (see `server.ts`). */
  readonly realtimeFeed?: RealtimeFeed;
  /** Who has each tournament's public pages open; the realtime server fills it (see `server.ts`). */
  readonly viewers?: ViewerCounter;
}

export function createApp(context: ApplicationContext, options: AppOptions = {}) {
  const app = express();
  // Off unless configured: rate limits then key on the TCP peer and no header is believed.
  app.set('trust proxy', context.config.TRUST_PROXY);
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors({ origin: context.config.CORS_ORIGIN.split(',').map((origin) => origin.trim()), credentials: true }));
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());
  app.use(requestContext);

  const auth = createAuthService(context);
  const communities = createCommunityService(context);
  const tournaments = createTournamentService(context);
  const registrations = createRegistrationService(context);
  const standings = createStandingsService(context);
  const stages = createStageService(context, standings);
  const matches = createMatchService(context);
  const users = createUserService(context);
  const directory = createPlayerDirectoryService(context);
  const tmsClient = options.tmsClient !== undefined
    ? options.tmsClient
    : context.config.TMS_API_BASE_URL && context.config.TMS_API_PASSKEY
      ? createTmsClient({ baseUrl: context.config.TMS_API_BASE_URL, passkey: context.config.TMS_API_PASSKEY })
      : null;
  const tms = createTmsSyncService(context, tournaments, registrations, tmsClient);

  const publicLive = createPublicLiveService(context);
  const viewers = options.viewers ?? createViewerCounter();

  app.get('/health', async (_request, response) => {
    await context.db.execute(sql`select 1`);
    success(response, { status: 'ok' });
  });
  app.use('/api/v1/auth', authRoutes(context, auth));
  app.use('/api/v1/public', rateLimit({ limit: context.config.PUBLIC_RATE_LIMIT_PER_MINUTE }), publicCacheControl({ allowedOrigins: context.config.CORS_ORIGIN.split(',').map((origin) => origin.trim()) }), ...(options.publicCache ? [options.publicCache.middleware] : []), publicRoutes(tournaments, registrations, stages, standings, matches, publicLive));
  // Every admin tab stays mounted (Radix Tabs hides inactive panels, it doesn't unmount
  // them), and each one subscribes to realtime category/tournament invalidation
  // independently (see the Stages/Standings/Bracket/Registrations admin components) so
  // it reflects changes made from elsewhere without a manual reload. That correctness
  // property means a single category-scoped mutation can legitimately trigger several
  // simultaneous refetches from one open admin session — matching the scorer limit
  // gives that real, correctly-reactive traffic the same room scorer already has.
  //
  // Authorization here is per-route, per-resource (see `tenant-access.ts`) rather than
  // a blanket role gate: there is no global ADMIN or SCORER role any more (MC-6/MC-7),
  // only a caller's membership role in the specific community that owns whatever
  // resource the route names.
  app.use('/api/v1/admin', authenticate(auth), rateLimit({ limit: 300, key: (request) => request.principal?.id ?? request.ip ?? 'unknown' }), adminRoutes(context, tournaments, registrations, stages, standings, matches, users, directory, tms, publicLive, viewers));
  app.use('/api/v1/status', authenticate(auth), rateLimit({ limit: 60, key: (request) => request.principal?.id ?? request.ip ?? 'unknown' }), statusRoutes(createStatusService(context, viewers)));
  app.use('/api/v1/scorer', authenticate(auth), rateLimit({ limit: 300, key: (request) => request.principal?.id ?? request.ip ?? 'unknown' }), scorerRoutes(matches, createShuttleService(context), createTournamentLogoService(context)));
  // Its own limit: what the scoresheet records must never use up the scorers' requests.
  app.use('/api/v1/rally-logs', authenticate(auth), rateLimit({ limit: 120, key: (request) => request.principal?.id ?? request.ip ?? 'unknown' }), rallyLogRoutes(matches));
  app.use('/api/v1/realtime', authenticate(auth), rateLimit({ limit: 300, key: (request) => request.principal?.id ?? request.ip ?? 'unknown' }), realtimeRoutes(context, options.realtimeFeed ?? createRealtimeFeed()));
  app.use('/api/v1/communities', authenticate(auth), rateLimit({ limit: 300, key: (request) => request.principal?.id ?? request.ip ?? 'unknown' }), communityRoutes(context, communities));
  app.use('/api/v1/invitations', rateLimit({ limit: 60 }), invitationRoutes(auth, communities));

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
