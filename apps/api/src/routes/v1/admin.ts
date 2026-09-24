import {
  assignScorerRequestSchema,
  assignSeedsRequestSchema,
  autoScheduleRequestSchema,
  cancelMatchRequestSchema,
  cancelTournamentRequestSchema,
  confirmRegistrationRequestSchema,
  correctMatchRequestSchema,
  createCategoryRequestSchema,
  createCourtRequestSchema,
  createPlayerRequestSchema,
  createRegistrationRequestSchema,
  createScorerAssignmentRequestSchema,
  createStagePlanRequestSchema,
  createTournamentRequestSchema,
  createUserRequestSchema,
  entityIdSchema,
  executeDrawRequestSchema,
  generateBracketRequestSchema,
  listMatchesQuerySchema,
  listRegistrationsQuerySchema,
  listTournamentsQuerySchema,
  overrideConfigurationRequestSchema,
  recomputeBracketRequestSchema,
  recordTieBreakRequestSchema,
  rejectRegistrationRequestSchema,
  reopenMatchRequestSchema,
  reopenTournamentRequestSchema,
  replaceConfigurationRequestSchema,
  resetStageRequestSchema,
  scheduleMatchRequestSchema,
  searchPlayersQuerySchema,
  updateBracketSlotRequestSchema,
  updateCategoryRequestSchema,
  updateCourtRequestSchema,
  updateGroupMembershipsRequestSchema,
  updatePlayerRequestSchema,
  updateRegistrationRequestSchema,
  updateTeamRequestSchema,
  updateTournamentRequestSchema,
  validateCategoryRequestSchema,
  withdrawTeamRequestSchema,
} from '@tournament/contracts';
import { Router } from 'express';
import { z } from 'zod';

import type { ApplicationContext } from '../../application/context.js';
import type { MatchService } from '../../application/match-service.js';
import type { RegistrationService } from '../../application/registration-service.js';
import type { StageService } from '../../application/stage-service.js';
import type { StandingsService } from '../../application/standings-service.js';
import type { TournamentService } from '../../application/tournament-service.js';
import type { UserService } from '../../application/user-service.js';
import { collection, success } from '../../http/responses.js';
import { idempotent } from '../../middleware/idempotency.js';
import { validate } from '../../middleware/validation.js';

const idParams = z.object({ id: entityIdSchema });
const groupParams = z.object({ groupId: entityIdSchema });
const auditQuery = z.object({
  tournamentId: entityIdSchema.optional(),
  entityType: z.string().max(100).optional(),
  entityId: entityIdSchema.optional(),
  actorId: entityIdSchema.optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
});

export function adminRoutes(
  context: ApplicationContext,
  tournaments: TournamentService,
  registrations: RegistrationService,
  stages: StageService,
  standings: StandingsService,
  matches: MatchService,
  users: UserService,
) {
  const router = Router();
  const idem = idempotent(context);

  router.get('/tournaments', validate('query', listTournamentsQuerySchema), async (request, response) => collection(response, await tournaments.listTournaments(request.query)));
  router.post('/tournaments', validate('body', createTournamentRequestSchema), async (request, response) => success(response, await tournaments.createTournament(request.body, request.principal!, request.requestId), 201));
  router.get('/tournaments/:id', validate('params', idParams), async (request, response) => success(response, await tournaments.getTournamentById(String(request.params.id), true)));
  router.patch('/tournaments/:id', validate('params', idParams), validate('body', updateTournamentRequestSchema), async (request, response) => success(response, await tournaments.updateTournament(String(request.params.id), request.body, request.principal!, request.requestId)));
  router.delete('/tournaments/:id', validate('params', idParams), async (request, response) => { await tournaments.deleteTournament(String(request.params.id)); success(response, { deleted: true }); });
  for (const action of ['publish', 'close-registration', 'start', 'complete'] as const) {
    router.post(`/tournaments/:id/${action}`, validate('params', idParams), idem, async (request, response) => success(response, await tournaments.transitionTournament(String(request.params.id), action, undefined, request.principal!, request.requestId)));
  }
  router.post('/tournaments/:id/cancel', validate('params', idParams), validate('body', cancelTournamentRequestSchema), idem, async (request, response) => success(response, await tournaments.transitionTournament(String(request.params.id), 'cancel', request.body.reason, request.principal!, request.requestId)));
  router.post('/tournaments/:id/reopen', validate('params', idParams), validate('body', reopenTournamentRequestSchema), idem, async (request, response) => success(response, await tournaments.transitionTournament(String(request.params.id), 'reopen', request.body.reason, request.principal!, request.requestId)));

  router.get('/tournaments/:id/categories', validate('params', idParams), async (request, response) => collection(response, await tournaments.listCategories(String(request.params.id), true)));
  router.post('/tournaments/:id/categories', validate('params', idParams), validate('body', createCategoryRequestSchema), async (request, response) => success(response, await tournaments.createCategory(String(request.params.id), request.body, request.principal!, request.requestId), 201));
  router.get('/categories/:id', validate('params', idParams), async (request, response) => success(response, await tournaments.getCategory(String(request.params.id), true)));
  router.patch('/categories/:id', validate('params', idParams), validate('body', updateCategoryRequestSchema), async (request, response) => success(response, await tournaments.updateCategory(String(request.params.id), request.body, request.principal!, request.requestId)));
  router.delete('/categories/:id', validate('params', idParams), async (request, response) => { await tournaments.deleteCategory(String(request.params.id)); success(response, { deleted: true }); });
  router.post('/categories/:id/validate', validate('params', idParams), validate('body', validateCategoryRequestSchema), async (request, response) => success(response, await tournaments.validateCategory(String(request.params.id), request.body)));
  router.get('/categories/:id/configuration', validate('params', idParams), async (request, response) => success(response, await tournaments.getConfiguration(String(request.params.id))));
  router.put('/categories/:id/configuration', validate('params', idParams), validate('body', replaceConfigurationRequestSchema), idem, async (request, response) => success(response, await tournaments.replaceConfiguration(String(request.params.id), request.body, request.principal!, false, request.requestId)));
  router.get('/categories/:id/configuration/versions', validate('params', idParams), async (request, response) => collection(response, await tournaments.listConfigurationVersions(String(request.params.id))));
  router.post('/categories/:id/configuration/override', validate('params', idParams), validate('body', overrideConfigurationRequestSchema), idem, async (request, response) => success(response, await tournaments.replaceConfiguration(String(request.params.id), request.body, request.principal!, true, request.requestId)));
  router.get('/configuration/defaults', (_request, response) => success(response, tournaments.defaults()));

  router.get('/players', validate('query', searchPlayersQuerySchema), async (request, response) => collection(response, await registrations.listPlayers(request.query)));
  router.post('/players', validate('body', createPlayerRequestSchema), async (request, response) => success(response, await registrations.createPlayer(request.body), 201));
  router.patch('/players/:id', validate('params', idParams), validate('body', updatePlayerRequestSchema), async (request, response) => success(response, await registrations.updatePlayer(String(request.params.id), request.body)));

  router.get('/categories/:id/registrations', validate('params', idParams), validate('query', listRegistrationsQuerySchema), async (request, response) => collection(response, await registrations.listRegistrations(String(request.params.id), request.query)));
  router.post('/categories/:id/registrations', validate('params', idParams), validate('body', createRegistrationRequestSchema), async (request, response) => success(response, await registrations.createRegistration(String(request.params.id), request.body), 201));
  router.patch('/registrations/:id', validate('params', idParams), validate('body', updateRegistrationRequestSchema), async (request, response) => success(response, await registrations.updateRegistration(String(request.params.id), request.body)));
  router.post('/registrations/:id/confirm', validate('params', idParams), validate('body', confirmRegistrationRequestSchema), idem, async (request, response) => success(response, await registrations.confirmRegistration(String(request.params.id), request.body, request.principal!, request.requestId)));
  router.post('/registrations/:id/reject', validate('params', idParams), validate('body', rejectRegistrationRequestSchema), async (request, response) => success(response, await registrations.setRegistrationStatus(String(request.params.id), 'REJECTED', request.principal!, request.body, request.requestId)));
  router.post('/registrations/:id/waitlist', validate('params', idParams), async (request, response) => success(response, await registrations.setRegistrationStatus(String(request.params.id), 'WAITLISTED', request.principal!, undefined, request.requestId)));
  router.delete('/registrations/:id', validate('params', idParams), async (request, response) => success(response, await registrations.setRegistrationStatus(String(request.params.id), 'CANCELLED', request.principal!, undefined, request.requestId)));

  router.get('/categories/:id/teams', validate('params', idParams), async (request, response) => collection(response, await registrations.listTeams(String(request.params.id), true)));
  router.patch('/teams/:id', validate('params', idParams), validate('body', updateTeamRequestSchema), async (request, response) => success(response, await registrations.updateTeam(String(request.params.id), request.body)));
  router.post('/teams/:id/withdraw', validate('params', idParams), validate('body', withdrawTeamRequestSchema), idem, async (request, response) => success(response, await registrations.withdrawTeam(String(request.params.id), request.body, request.principal!, false, request.requestId)));
  router.post('/teams/:id/disqualify', validate('params', idParams), validate('body', withdrawTeamRequestSchema), idem, async (request, response) => success(response, await registrations.withdrawTeam(String(request.params.id), request.body, request.principal!, true, request.requestId)));
  router.post('/categories/:id/teams/seeds', validate('params', idParams), validate('body', assignSeedsRequestSchema), idem, async (request, response) => collection(response, await registrations.assignSeeds(String(request.params.id), request.body)));

  router.get('/categories/:id/stages', validate('params', idParams), async (request, response) => collection(response, await stages.listStages(String(request.params.id))));
  router.post('/categories/:id/stages', validate('params', idParams), validate('body', createStagePlanRequestSchema), idem, async (request, response) => collection(response, await stages.createStagePlan(String(request.params.id), request.body)));
  router.post('/stages/:id/preview-draw', validate('params', idParams), validate('body', executeDrawRequestSchema), async (request, response) => success(response, await stages.previewDraw(String(request.params.id), request.body)));
  router.post('/stages/:id/activate', validate('params', idParams), validate('body', executeDrawRequestSchema), idem, async (request, response) => success(response, await stages.activate(String(request.params.id), request.body, request.principal!, request.requestId)));
  router.post('/stages/:id/complete', validate('params', idParams), idem, async (request, response) => success(response, await stages.complete(String(request.params.id), request.principal!, request.requestId)));
  router.post('/stages/:id/reset', validate('params', idParams), validate('body', resetStageRequestSchema), idem, async (request, response) => success(response, await stages.reset(String(request.params.id), request.body, request.principal!, request.requestId)));
  router.get('/stages/:id/groups', validate('params', idParams), async (request, response) => collection(response, await stages.groups(String(request.params.id))));
  router.patch('/groups/:groupId/memberships', validate('params', groupParams), validate('body', updateGroupMembershipsRequestSchema), idem, async (request, response) => collection(response, await stages.updateMemberships(String(request.params.groupId), request.body, request.principal!, request.requestId)));
  router.post('/groups/:groupId/tie-break', validate('params', groupParams), validate('body', recordTieBreakRequestSchema), idem, async (request, response) => success(response, await standings.recordTieBreak(String(request.params.groupId), request.body, request.principal!, request.requestId)));
  router.post('/categories/:id/standings/recompute', validate('params', idParams), idem, async (request, response) => success(response, await standings.recompute(String(request.params.id))));
  router.get('/categories/:id/qualification', validate('params', idParams), async (request, response) => success(response, await standings.qualification(String(request.params.id))));
  router.post('/stages/:id/bracket/preview', validate('params', idParams), validate('body', generateBracketRequestSchema), async (request, response) => success(response, await stages.previewBracket(String(request.params.id), request.body)));
  router.post('/stages/:id/bracket/generate', validate('params', idParams), validate('body', generateBracketRequestSchema), idem, async (request, response) => success(response, await stages.generateBracket(String(request.params.id), request.body, request.principal!, request.requestId)));
  router.patch('/bracket-slots/:id', validate('params', idParams), validate('body', updateBracketSlotRequestSchema), idem, async (request, response) => success(response, await stages.updateBracketSlot(String(request.params.id), request.body, request.principal!, request.requestId)));
  router.post('/brackets/:id/recompute', validate('params', idParams), validate('body', recomputeBracketRequestSchema), idem, async (request, response) => success(response, await stages.recomputeBracket(String(request.params.id), request.body.reason, request.principal!, request.requestId)));

  router.get('/matches', validate('query', listMatchesQuerySchema), async (request, response) => collection(response, await matches.list(request.query)));
  router.get('/matches/:id', validate('params', idParams), async (request, response) => success(response, await matches.get(String(request.params.id), true)));
  router.patch('/matches/:id/schedule', validate('params', idParams), validate('body', scheduleMatchRequestSchema), async (request, response) => success(response, await matches.schedule(String(request.params.id), request.body)));
  router.post('/matches/:id/assign-scorer', validate('params', idParams), validate('body', assignScorerRequestSchema), async (request, response) => success(response, await matches.assignScorer(String(request.params.id), request.body)));
  router.post('/matches/:id/cancel', validate('params', idParams), validate('body', cancelMatchRequestSchema), async (request, response) => success(response, await matches.cancel(String(request.params.id), request.body.reason, request.principal!, request.requestId)));
  router.post('/matches/:id/correct', validate('params', idParams), validate('body', correctMatchRequestSchema), idem, async (request, response) => success(response, await matches.correct(String(request.params.id), request.body, request.principal!, request.requestId)));
  router.post('/matches/:id/reopen', validate('params', idParams), validate('body', reopenMatchRequestSchema), async (request, response) => success(response, await matches.reopen(String(request.params.id), request.body.reason, request.principal!, request.requestId)));
  router.post('/categories/:id/schedule/auto', validate('params', idParams), validate('body', autoScheduleRequestSchema), idem, async (request, response) => collection(response, await matches.autoSchedule(String(request.params.id), request.body)));

  router.get('/tournaments/:id/courts', validate('params', idParams), async (request, response) => collection(response, await tournaments.listCourts(String(request.params.id))));
  router.post('/tournaments/:id/courts', validate('params', idParams), validate('body', createCourtRequestSchema), async (request, response) => success(response, await tournaments.createCourt(String(request.params.id), request.body), 201));
  router.patch('/courts/:id', validate('params', idParams), validate('body', updateCourtRequestSchema), async (request, response) => success(response, await tournaments.updateCourt(String(request.params.id), request.body)));
  router.delete('/courts/:id', validate('params', idParams), async (request, response) => { await tournaments.deleteCourt(String(request.params.id)); success(response, { deleted: true }); });

  router.get('/users', async (_request, response) => collection(response, await users.list()));
  router.post('/users', validate('body', createUserRequestSchema), async (request, response) => success(response, await users.create(request.body), 201));
  router.post('/users/:id/assignments', validate('params', idParams), validate('body', createScorerAssignmentRequestSchema), async (request, response) => success(response, await users.assign(String(request.params.id), request.body), 201));
  router.get('/audit', validate('query', auditQuery), async (request, response) => collection(response, await tournaments.audit(request.query)));

  return router;
}
