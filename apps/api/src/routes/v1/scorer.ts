import {
  relayCommandRequestSchema,
  assignedMatchesQuerySchema,
  completeMatchRequestSchema,
  completeSetRequestSchema,
  entityIdSchema,
  matchSetParamsSchema,
  recordPointRequestSchema,
  reportRetirementRequestSchema,
  reportWalkoverRequestSchema,
  startMatchRequestSchema,
  startSetRequestSchema,
  undoLastPointRequestSchema,
  updateSetScoreRequestSchema,
} from '@tournament/contracts';
import { Router } from 'express';
import { z } from 'zod';

import type { MatchService } from '../../application/match-service.js';
import { collection, success } from '../../http/responses.js';
import { validate } from '../../middleware/validation.js';

const idParams = z.object({ id: entityIdSchema });

export function scorerRoutes(matches: MatchService) {
  const router = Router();
  router.get('/matches/assigned', validate('query', assignedMatchesQuerySchema), async (request, response) => {
    const query = assignedMatchesQuerySchema.parse(request.query);
    collection(response, await matches.assigned(request.principal!, query.status));
  });
  router.get('/matches/:id', validate('params', idParams), async (request, response) => {
    success(response, await matches.getForScorer(String(request.params.id), request.principal!));
  });
  router.post('/matches/:id/start', validate('params', idParams), validate('body', startMatchRequestSchema), async (request, response) => {
    success(response, await matches.start(String(request.params.id), request.body.expectedRevision, request.principal!));
  });
  router.post('/matches/:id/sets', validate('params', idParams), validate('body', startSetRequestSchema), async (request, response) => {
    success(response, await matches.startSet(String(request.params.id), request.body.expectedRevision, request.principal!));
  });
  router.patch('/matches/:id/sets/:setNumber', validate('params', matchSetParamsSchema), validate('body', updateSetScoreRequestSchema), async (request, response) => {
    success(response, await matches.updateScore(String(request.params.id), Number(request.params.setNumber), request.body.homeScore, request.body.awayScore, request.body.expectedRevision, request.principal!));
  });
  router.post('/matches/:id/sets/:setNumber/point', validate('params', matchSetParamsSchema), validate('body', recordPointRequestSchema), async (request, response) => {
    success(response, await matches.point(String(request.params.id), Number(request.params.setNumber), request.body.team, request.body.expectedRevision, request.principal!));
  });
  router.post('/matches/:id/sets/:setNumber/undo', validate('params', matchSetParamsSchema), validate('body', undoLastPointRequestSchema), async (request, response) => {
    success(response, await matches.undo(String(request.params.id), Number(request.params.setNumber), request.body.expectedRevision, request.principal!));
  });
  router.post('/matches/:id/sets/:setNumber/complete', validate('params', matchSetParamsSchema), validate('body', completeSetRequestSchema), async (request, response) => {
    success(response, await matches.completeSet(String(request.params.id), Number(request.params.setNumber), request.body.expectedRevision, request.principal!));
  });
  router.post('/matches/:id/complete', validate('params', idParams), validate('body', completeMatchRequestSchema), async (request, response) => {
    success(response, await matches.complete(String(request.params.id), request.body.expectedRevision, request.principal!));
  });
  router.post('/matches/:id/walkover', validate('params', idParams), validate('body', reportWalkoverRequestSchema), async (request, response) => {
    success(response, await matches.walkover(String(request.params.id), request.body.walkoverAgainstTeamId, request.body.expectedRevision, request.principal!));
  });
  router.post('/matches/:id/retire', validate('params', idParams), validate('body', reportRetirementRequestSchema), async (request, response) => {
    success(response, await matches.retire(String(request.params.id), request.body.retiredTeamId, request.body.expectedRevision, request.principal!));
  });
  router.post('/matches/:id/relay', validate('params', idParams), validate('body', relayCommandRequestSchema), async (request, response) => {
    success(response, await matches.relayCommand(String(request.params.id), relayCommandRequestSchema.parse(request.body), request.principal!, false, request.requestId));
  });
  return router;
}
