import { Router } from 'express';

import type { StatusService } from '../../application/status-service.js';
import { success } from '../../http/responses.js';

/** How the server and the app are doing, for the people named in STATUS_VIEWER_EMAILS. */
export function statusRoutes(status: StatusService) {
  const router = Router();
  router.get('/', async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    success(response, await status.read(request.principal!));
  });
  return router;
}
