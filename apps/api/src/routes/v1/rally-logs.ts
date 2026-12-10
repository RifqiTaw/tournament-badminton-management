import { entityIdSchema, saveRalliesRequestSchema } from '@tournament/contracts';
import { Router } from 'express';
import { z } from 'zod';

import type { MatchService } from '../../application/match-service.js';
import { success } from '../../http/responses.js';
import { validate } from '../../middleware/validation.js';

const params = z.object({ id: entityIdSchema, setNumber: z.coerce.number().int().min(1).max(9) });

/** Where court phones leave the rallies of finished games, for the printed scoresheet. */
export function rallyLogRoutes(matches: MatchService) {
  const router = Router();
  router.put('/matches/:id/sets/:setNumber', validate('params', params), validate('body', saveRalliesRequestSchema), async (request, response) => {
    const body = saveRalliesRequestSchema.parse(request.body);
    success(response, await matches.saveRallies(String(request.params.id), Number(request.params.setNumber), body.rallies, request.principal!));
  });
  return router;
}
