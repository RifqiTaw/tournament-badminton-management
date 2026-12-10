import {
  callRefereeRequestSchema,
  disqualifyRequestSchema,
  matchIncidentParamsSchema,
  recordIncidentRequestSchema,
  relayCommandRequestSchema,
  completeMatchRequestSchema,
  completeSetRequestSchema,
  entityIdSchema,
  matchSetParamsSchema,
  recordPointRequestSchema,
  reportRetirementRequestSchema,
  reportWalkoverRequestSchema,
  setServiceRequestSchema,
  setShuttlesRequestSchema,
  startMatchRequestSchema,
  startSetRequestSchema,
  syncSetScoreRequestSchema,
  undoLastPointRequestSchema,
  updateSetScoreRequestSchema,
} from '@tournament/contracts';
import { Router, type Request } from 'express';
import { z } from 'zod';

import type { MatchService } from '../../application/match-service.js';
import type { ShuttleService } from '../../application/shuttle-service.js';
import type { TournamentLogoService } from '../../application/tournament-logo-service.js';
import { fail } from '../../application/errors.js';
import { collection, success } from '../../http/responses.js';
import { validate } from '../../middleware/validation.js';

const idParams = z.object({ id: entityIdSchema });
const logosParams = z.object({ tournamentId: entityIdSchema });
const logoParams = z.object({ tournamentId: entityIdSchema, logoId: entityIdSchema });
const queueParams = z.object({ tournamentId: entityIdSchema, courtId: entityIdSchema });

/** The court phone's own id, kept in its browser; it is what locks a live match to one phone. */
const deviceSchema = z.string().trim().min(8).max(100);
const deviceOf = (request: Request): string | undefined => {
  const header = request.header('x-scorer-device');
  if (header === undefined) return undefined;
  const parsed = deviceSchema.safeParse(header);
  if (!parsed.success) fail('VALIDATION_FAILED', 'ID perangkat wasit tidak valid');
  return parsed.data;
};

export function scorerRoutes(matches: MatchService, shuttles: ShuttleService, logos: TournamentLogoService) {
  const router = Router();
  router.get('/courts', async (request, response) => {
    collection(response, await matches.scorerCourts(request.principal!));
  });
  router.get('/tournaments/:tournamentId/courts/:courtId/queue', validate('params', queueParams), async (request, response) => {
    collection(response, await matches.courtQueue(request.principal!, String(request.params.tournamentId), String(request.params.courtId)));
  });
  // For the monitors' waiting screen.
  router.get('/tournaments/:tournamentId/logos', validate('params', logosParams), async (request, response) => {
    collection(response, await logos.refs(request.principal!, String(request.params.tournamentId)));
  });
  router.get('/tournaments/:tournamentId/logos/:logoId', validate('params', logoParams), async (request, response) => {
    success(response, await logos.read(request.principal!, String(request.params.tournamentId), String(request.params.logoId)));
  });
  router.get('/matches/:id', validate('params', idParams), async (request, response) => {
    success(response, await matches.getForScorer(String(request.params.id), request.principal!));
  });
  router.post('/matches/:id/claim', validate('params', idParams), async (request, response) => {
    const device = deviceOf(request);
    if (device === undefined) fail('VALIDATION_FAILED', 'ID perangkat wasit wajib dikirim');
    success(response, await matches.claim(String(request.params.id), request.principal!, device));
  });
  router.post('/matches/:id/start', validate('params', idParams), validate('body', startMatchRequestSchema), async (request, response) => {
    success(response, await matches.start(String(request.params.id), request.body.expectedRevision, request.principal!, deviceOf(request)));
  });
  router.post('/matches/:id/sets', validate('params', idParams), validate('body', startSetRequestSchema), async (request, response) => {
    success(response, await matches.startSet(String(request.params.id), request.body.expectedRevision, request.principal!, deviceOf(request), request.body.setNumber));
  });
  router.patch('/matches/:id/sets/:setNumber', validate('params', matchSetParamsSchema), validate('body', updateSetScoreRequestSchema), async (request, response) => {
    success(response, await matches.updateScore(String(request.params.id), Number(request.params.setNumber), request.body.homeScore, request.body.awayScore, request.body.expectedRevision, request.principal!, deviceOf(request)));
  });
  // The court phone's live score: idempotent, and refused only when the server changed meanwhile.
  router.put('/matches/:id/sets/:setNumber/score', validate('params', matchSetParamsSchema), validate('body', syncSetScoreRequestSchema), async (request, response) => {
    success(response, await matches.syncScore(String(request.params.id), Number(request.params.setNumber), request.body, request.principal!, deviceOf(request)));
  });
  router.put('/matches/:id/sets/:setNumber/service', validate('params', matchSetParamsSchema), validate('body', setServiceRequestSchema), async (request, response) => {
    success(response, await matches.setService(String(request.params.id), Number(request.params.setNumber), request.body.serviceState, { home: request.body.previousHomeScore, away: request.body.previousAwayScore }, request.principal!, deviceOf(request)));
  });
  router.post('/matches/:id/sets/:setNumber/point', validate('params', matchSetParamsSchema), validate('body', recordPointRequestSchema), async (request, response) => {
    success(response, await matches.point(String(request.params.id), Number(request.params.setNumber), request.body.team, request.body.expectedRevision, request.principal!, deviceOf(request)));
  });
  router.post('/matches/:id/sets/:setNumber/undo', validate('params', matchSetParamsSchema), validate('body', undoLastPointRequestSchema), async (request, response) => {
    success(response, await matches.undo(String(request.params.id), Number(request.params.setNumber), request.body.expectedRevision, request.principal!, deviceOf(request)));
  });
  router.post('/matches/:id/sets/:setNumber/complete', validate('params', matchSetParamsSchema), validate('body', completeSetRequestSchema), async (request, response) => {
    success(response, await matches.completeSet(String(request.params.id), Number(request.params.setNumber), request.body.expectedRevision, request.principal!, deviceOf(request)));
  });
  router.post('/matches/:id/complete', validate('params', idParams), validate('body', completeMatchRequestSchema), async (request, response) => {
    success(response, await matches.complete(String(request.params.id), request.body.expectedRevision, request.principal!, deviceOf(request)));
  });
  router.post('/matches/:id/walkover', validate('params', idParams), validate('body', reportWalkoverRequestSchema), async (request, response) => {
    success(response, await matches.walkover(String(request.params.id), request.body.walkoverAgainstTeamId, request.body.expectedRevision, request.principal!, deviceOf(request)));
  });
  // "Panggil referee": open (or update) the court's call, read it, or take it back.
  router.get('/matches/:id/referee-call', validate('params', idParams), async (request, response) => {
    success(response, await matches.refereeCallOf(String(request.params.id), request.principal!));
  });
  router.post('/matches/:id/referee-call', validate('params', idParams), validate('body', callRefereeRequestSchema), async (request, response) => {
    success(response, await matches.callReferee(String(request.params.id), request.body.reason, request.principal!));
  });
  router.delete('/matches/:id/referee-call', validate('params', idParams), async (request, response) => {
    success(response, await matches.cancelRefereeCall(String(request.params.id), request.principal!));
  });
  router.post('/matches/:id/retire', validate('params', idParams), validate('body', reportRetirementRequestSchema), async (request, response) => {
    success(response, await matches.retire(String(request.params.id), request.body.retiredTeamId, request.body.expectedRevision, request.principal!, deviceOf(request)));
  });
  // Cards, injuries and stoppages; the id comes from the phone, so a resend is harmless.
  router.post('/matches/:id/incidents', validate('params', idParams), validate('body', recordIncidentRequestSchema), async (request, response) => {
    success(response, await matches.recordIncident(String(request.params.id), request.body, request.principal!, deviceOf(request)));
  });
  router.delete('/matches/:id/incidents/:incidentId', validate('params', matchIncidentParamsSchema), async (request, response) => {
    success(response, await matches.removeIncident(String(request.params.id), String(request.params.incidentId), request.principal!, deviceOf(request), request.requestId));
  });
  router.post('/matches/:id/disqualify', validate('params', idParams), validate('body', disqualifyRequestSchema), async (request, response) => {
    success(response, await matches.disqualify(String(request.params.id), request.body, request.principal!, deviceOf(request), request.requestId));
  });
  // Shuttles used, sent as a total so a resend after a lost connection is harmless.
  router.get('/matches/:id/shuttles', validate('params', idParams), async (request, response) => {
    success(response, await shuttles.getForScorer(String(request.params.id), request.principal!));
  });
  router.put('/matches/:id/shuttles', validate('params', idParams), validate('body', setShuttlesRequestSchema), async (request, response) => {
    success(response, await shuttles.setFromScorer(String(request.params.id), request.body.count, request.principal!, deviceOf(request)));
  });
  router.post('/matches/:id/relay', validate('params', idParams), validate('body', relayCommandRequestSchema), async (request, response) => {
    success(response, await matches.relayCommand(String(request.params.id), relayCommandRequestSchema.parse(request.body), request.principal!, false, request.requestId, deviceOf(request)));
  });
  return router;
}
