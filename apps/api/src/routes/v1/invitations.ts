import { Router } from 'express';
import { z } from 'zod';

import type { AuthService } from '../../application/auth-service.js';
import type { CommunityService } from '../../application/community-service.js';
import { success } from '../../http/responses.js';
import { authenticate } from '../../middleware/auth.js';
import { validate } from '../../middleware/validation.js';

const tokenParams = z.object({ token: z.string().min(1) });

/**
 * Token-addressed, not community-addressed: the invitee follows an emailed link and
 * has no community membership yet, so this cannot sit under `/communities/:id/...`.
 * The preview is intentionally public (no `authenticate`) — an invitee who does not
 * yet have an account must be able to see what they were invited to before
 * registering (MC-5's "existing user or new-user-then-accept").
 */
export function invitationRoutes(auth: AuthService, communities: CommunityService) {
  const router = Router();

  router.get('/:token/preview', validate('params', tokenParams), async (request, response) => {
    success(response, await communities.previewInvitation(String(request.params.token)));
  });

  router.post('/:token/accept', authenticate(auth), validate('params', tokenParams), async (request, response) => {
    success(response, await communities.acceptInvitation(String(request.params.token), request.principal!));
  });

  return router;
}
