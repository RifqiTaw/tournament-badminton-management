import { loginRequestSchema, registerRequestSchema } from '@tournament/contracts';
import { Router } from 'express';

import type { ApplicationContext } from '../../application/context.js';
import type { AuthService } from '../../application/auth-service.js';
import { success } from '../../http/responses.js';
import { authenticate } from '../../middleware/auth.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { validate } from '../../middleware/validation.js';

const REFRESH_COOKIE = 'refresh_token';

function cookieOptions(context: ApplicationContext) {
  return {
    httpOnly: true,
    secure: context.config.COOKIE_SECURE,
    sameSite: 'strict' as const,
    path: '/api/v1/auth',
    maxAge: context.config.REFRESH_TOKEN_TTL_SECONDS * 1000,
  };
}

export function authRoutes(context: ApplicationContext, auth: AuthService) {
  const router = Router();

  // Distinct from (and more generous than) /login's limit: registration has no
  // credential-guessing risk to defend against, and a shared IP (an office, a
  // classroom, a family) legitimately registering several accounts in one sitting is a
  // realistic, non-adversarial pattern that a login-strength limit would wrongly block.
  router.post('/register', rateLimit({ limit: 20, exponentialBackoff: true }), validate('body', registerRequestSchema), async (request, response) => {
    const result = await auth.register(request.body);
    response.cookie(REFRESH_COOKIE, result.refreshToken, cookieOptions(context));
    success(response, { accessToken: result.accessToken, expiresIn: result.expiresIn, user: result.user }, 201);
  });

  router.post('/login', rateLimit({ limit: 5, exponentialBackoff: true }), validate('body', loginRequestSchema), async (request, response) => {
    const result = await auth.login(request.body);
    response.cookie(REFRESH_COOKIE, result.refreshToken, cookieOptions(context));
    success(response, { accessToken: result.accessToken, expiresIn: result.expiresIn, user: result.user });
  });

  router.post('/refresh', async (request, response) => {
    const token = request.cookies[REFRESH_COOKIE] as string | undefined;
    const result = await auth.refresh(token ?? '');
    response.cookie(REFRESH_COOKIE, result.refreshToken, cookieOptions(context));
    success(response, { accessToken: result.accessToken, expiresIn: result.expiresIn, user: result.user });
  });

  router.post('/logout', async (request, response) => {
    await auth.logout(request.cookies[REFRESH_COOKIE] as string | undefined);
    response.clearCookie(REFRESH_COOKIE, cookieOptions(context));
    success(response, { loggedOut: true });
  });

  router.get('/me', authenticate(auth), async (request, response) => {
    success(response, await auth.me(request.principal!.id));
  });

  return router;
}
