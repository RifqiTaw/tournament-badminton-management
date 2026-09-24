import { sql } from 'drizzle-orm';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';

import type { ApplicationContext } from './application/context.js';
import { createAuthService } from './application/auth-service.js';
import { createMatchService } from './application/match-service.js';
import { createRegistrationService } from './application/registration-service.js';
import { createStageService } from './application/stage-service.js';
import { createStandingsService } from './application/standings-service.js';
import { createTournamentService } from './application/tournament-service.js';
import { createUserService } from './application/user-service.js';
import { success } from './http/responses.js';
import { authenticate, authorize } from './middleware/auth.js';
import { errorHandler, notFoundHandler } from './middleware/error-handler.js';
import { requestContext } from './middleware/request-context.js';
import { rateLimit } from './middleware/rate-limit.js';
import { adminRoutes } from './routes/v1/admin.js';
import { authRoutes } from './routes/v1/auth.js';
import { publicRoutes } from './routes/v1/public.js';
import { scorerRoutes } from './routes/v1/scorer.js';

export function createApp(context: ApplicationContext) {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors({ origin: context.config.CORS_ORIGIN.split(',').map((origin) => origin.trim()), credentials: true }));
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());
  app.use(requestContext);

  const auth = createAuthService(context);
  const tournaments = createTournamentService(context);
  const registrations = createRegistrationService(context);
  const standings = createStandingsService(context);
  const stages = createStageService(context, standings);
  const matches = createMatchService(context);
  const users = createUserService(context);

  app.get('/health', async (_request, response) => {
    await context.db.execute(sql`select 1`);
    success(response, { status: 'ok' });
  });
  app.use('/api/v1/auth', authRoutes(context, auth));
  app.use('/api/v1/public', rateLimit({ limit: 120 }), publicRoutes(tournaments, registrations, stages, standings, matches));
  app.use('/api/v1/admin', authenticate(auth), authorize('ADMIN'), rateLimit({ limit: 120, key: (request) => request.principal?.id ?? request.ip ?? 'unknown' }), adminRoutes(context, tournaments, registrations, stages, standings, matches, users));
  app.use('/api/v1/scorer', authenticate(auth), authorize('ADMIN', 'SCORER'), rateLimit({ limit: 300, key: (request) => request.principal?.id ?? request.ip ?? 'unknown' }), scorerRoutes(matches));

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
