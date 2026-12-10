import {
  actingCommunityQuerySchema,
  addPlayerAffiliationRequestSchema,
  assignScorerRequestSchema,
  assignSeedsRequestSchema,
  autoScheduleRequestSchema,
  autoScheduleTournamentRequestSchema,
  callMatchRequestSchema,
  scheduleImportRequestSchema,
  participantImportRequestSchema,
  recordShuttlePaymentRequestSchema,
  setShuttlesRequestSchema,
  updateCategoryShuttleRequestSchema,
  updateShuttleRulesRequestSchema,
  cancelMatchRequestSchema,
  cancelTournamentRequestSchema,
  confirmRegistrationRequestSchema,
  relayCommandRequestSchema,
  correctMatchRequestSchema,
  createCategoryRequestSchema,
  createClubRequestSchema,
  createCourtRequestSchema,
  createPlayerRequestSchema,
  createRegistrationRequestSchema,
  createScorerAssignmentRequestSchema,
  createStagePlanRequestSchema,
  createTeamRosterRequestSchema,
  createTournamentRequestSchema,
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
  removeMatchRequestSchema,
  resetShuttlesRequestSchema,
  removeUnplayedMatchesRequestSchema,
  purgeTournamentRequestSchema,
  reopenMatchRequestSchema,
  resetCategoryResultsRequestSchema,
  resetMatchResultRequestSchema,
  reopenTournamentRequestSchema,
  reportWalkoverRequestSchema,
  replaceConfigurationRequestSchema,
  replaceTeamPlayersRequestSchema,
  replaceTeamRosterRequestSchema,
  reorderGroupFixturesRequestSchema,
  resetStageRequestSchema,
  scheduleMatchRequestSchema,
  setRubberLineupRequestSchema,
  tmsEventsQuerySchema,
  tmsSyncRequestSchema,
  searchClubsQuerySchema,
  searchPlayerDirectoryQuerySchema,
  updateBracketSlotRequestSchema,
  updateCategoryRequestSchema,
  updateCourtRequestSchema,
  updateGroupMembershipsRequestSchema,
  updatePlayerRequestSchema,
  updateRegistrationRequestSchema,
  updateTeamRequestSchema,
  updateTournamentRequestSchema,
  upsertCommunityPlayerProfileRequestSchema,
  validateCategoryRequestSchema,
  withdrawTeamRequestSchema,
  updatePublicLiveRequestSchema,
  uploadTournamentLogoRequestSchema,
  orderTournamentLogosRequestSchema,
} from '@tournament/contracts';
import { Router } from 'express';
import { z } from 'zod';

import type { ApplicationContext } from '../../application/context.js';
import type { MatchService } from '../../application/match-service.js';
import { createTournamentLogoService } from '../../application/tournament-logo-service.js';
import type { PublicLiveService } from '../../application/public-live-service.js';
import type { ViewerCounter } from '../../realtime/viewers.js';
import type { PlayerDirectoryService } from '../../application/player-directory-service.js';
import type { RegistrationService } from '../../application/registration-service.js';
import { createScheduleImportService } from '../../application/schedule-import/schedule-import-service.js';
import { createParticipantImportService } from '../../application/participant-import/participant-import-service.js';
import { createShuttleService } from '../../application/shuttle-service.js';
import type { StageService } from '../../application/stage-service.js';
import type { StandingsService } from '../../application/standings-service.js';
import type { TmsSyncService } from '../../application/tms-sync-service.js';
import type { TournamentService } from '../../application/tournament-service.js';
import { COMMUNITY_ADMIN_ROLES, requireCommunityRole, requireTenantAdmin } from '../../application/tenant-access.js';
import type { UserService } from '../../application/user-service.js';
import { collection, success } from '../../http/responses.js';
import { idempotent } from '../../middleware/idempotency.js';
import { validate } from '../../middleware/validation.js';

const idParams = z.object({ id: entityIdSchema });
const groupParams = z.object({ groupId: entityIdSchema });
const paymentParams = z.object({ id: entityIdSchema, paymentId: entityIdSchema });
const tmsEventParams = z.object({ eventId: z.coerce.number().int().min(0) });
const affiliationParams = z.object({ id: entityIdSchema, affiliationId: entityIdSchema });
const profileParams = z.object({ communityId: entityIdSchema, playerId: entityIdSchema });
const auditQuery = z.object({
  tournamentId: entityIdSchema,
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
  directory: PlayerDirectoryService,
  tms: TmsSyncService,
  publicLive: PublicLiveService,
  viewers: ViewerCounter,
) {
  const router = Router();
  const idem = idempotent(context);
  const scheduleImport = createScheduleImportService(context);
  const participantImport = createParticipantImportService(context, tournaments, registrations);
  const shuttles = createShuttleService(context);
  const logos = createTournamentLogoService(context);
  const tenant = (kind: Parameters<typeof requireTenantAdmin>[1], source?: Parameters<typeof requireTenantAdmin>[2]) =>
    requireTenantAdmin(context, kind, source);
  const community = (source?: Parameters<typeof requireCommunityRole>[2]) =>
    requireCommunityRole(context, COMMUNITY_ADMIN_ROLES, source);

  router.get('/tournaments', validate('query', listTournamentsQuerySchema), community({ in: 'query', field: 'communityId' }), async (request, response) => collection(response, await tournaments.listTournaments(request.query)));
  router.post('/tournaments', validate('body', createTournamentRequestSchema), community({ in: 'body', field: 'communityId' }), async (request, response) => success(response, await tournaments.createTournament(request.body, request.principal!, request.requestId), 201));
  router.get('/tournaments/:id', validate('params', idParams), tenant('tournament'), async (request, response) => success(response, await tournaments.getTournamentById(String(request.params.id), true)));
  // People with the tournament's public pages open right now (anonymous realtime connections).
  router.get('/tournaments/:id/viewers', validate('params', idParams), tenant('tournament'), (request, response) => success(response, { count: viewers.count(String(request.params.id)) }));
  router.patch('/tournaments/:id', validate('params', idParams), validate('body', updateTournamentRequestSchema), tenant('tournament'), async (request, response) => success(response, await tournaments.updateTournament(String(request.params.id), request.body, request.principal!, request.requestId)));
  router.delete('/tournaments/:id', validate('params', idParams), tenant('tournament'), async (request, response) => { await tournaments.deleteTournament(String(request.params.id)); success(response, { deleted: true }); });
  router.post('/tournaments/:id/purge', validate('params', idParams), validate('body', purgeTournamentRequestSchema), tenant('tournament'), idem, async (request, response) => { await tournaments.purgeTournament(String(request.params.id), request.body.reason, request.principal!, request.requestId); success(response, { deleted: true }); });
  for (const action of ['publish', 'close-registration', 'start', 'complete'] as const) {
    router.post(`/tournaments/:id/${action}`, validate('params', idParams), tenant('tournament'), idem, async (request, response) => success(response, await tournaments.transitionTournament(String(request.params.id), action, undefined, request.principal!, request.requestId)));
  }
  router.post('/tournaments/:id/cancel', validate('params', idParams), validate('body', cancelTournamentRequestSchema), tenant('tournament'), idem, async (request, response) => success(response, await tournaments.transitionTournament(String(request.params.id), 'cancel', request.body.reason, request.principal!, request.requestId)));
  router.post('/tournaments/:id/reopen', validate('params', idParams), validate('body', reopenTournamentRequestSchema), tenant('tournament'), idem, async (request, response) => success(response, await tournaments.transitionTournament(String(request.params.id), 'reopen', request.body.reason, request.principal!, request.requestId)));

  router.get('/tournaments/:id/categories', validate('params', idParams), tenant('tournament'), async (request, response) => collection(response, await tournaments.listCategories(String(request.params.id), true)));
  router.post('/tournaments/:id/categories', validate('params', idParams), validate('body', createCategoryRequestSchema), tenant('tournament'), async (request, response) => success(response, await tournaments.createCategory(String(request.params.id), request.body, request.principal!, request.requestId), 201));
  router.get('/categories/:id', validate('params', idParams), tenant('category'), async (request, response) => success(response, await tournaments.getCategory(String(request.params.id), true)));
  router.patch('/categories/:id', validate('params', idParams), validate('body', updateCategoryRequestSchema), tenant('category'), async (request, response) => success(response, await tournaments.updateCategory(String(request.params.id), request.body, request.principal!, request.requestId)));
  router.delete('/categories/:id', validate('params', idParams), tenant('category'), async (request, response) => { await tournaments.deleteCategory(String(request.params.id)); success(response, { deleted: true }); });
  router.post('/categories/:id/validate', validate('params', idParams), validate('body', validateCategoryRequestSchema), tenant('category'), async (request, response) => success(response, await tournaments.validateCategory(String(request.params.id), request.body)));
  router.get('/categories/:id/configuration', validate('params', idParams), tenant('category'), async (request, response) => success(response, await tournaments.getConfiguration(String(request.params.id))));
  router.put('/categories/:id/configuration', validate('params', idParams), validate('body', replaceConfigurationRequestSchema), tenant('category'), idem, async (request, response) => success(response, await tournaments.replaceConfiguration(String(request.params.id), request.body, request.principal!, false, request.requestId)));
  router.post('/categories/:id/configuration/apply-scoring', validate('params', idParams), tenant('category'), idem, async (request, response) => success(response, await tournaments.applyScoringToAll(String(request.params.id), request.principal!, request.requestId)));
  router.get('/categories/:id/configuration/versions', validate('params', idParams), tenant('category'), async (request, response) => collection(response, await tournaments.listConfigurationVersions(String(request.params.id))));
  router.post('/categories/:id/configuration/override', validate('params', idParams), validate('body', overrideConfigurationRequestSchema), tenant('category'), idem, async (request, response) => success(response, await tournaments.replaceConfiguration(String(request.params.id), request.body, request.principal!, true, request.requestId)));
  router.get('/configuration/defaults', (_request, response) => success(response, tournaments.defaults()));

  // Player directory. Players are global identities: every route names the ACTING
  // community (query `communityId`, or body for creates) and requires OWNER/ADMIN in it.
  // Search/read/register work for any player; shared-identity writes additionally need
  // the acting community's stewardship (checked in the service); private profiles are
  // only reachable through the community named in the URL.
  const acting = community({ in: 'query', field: 'communityId' });
  router.get('/players', validate('query', searchPlayerDirectoryQuerySchema), acting, async (request, response) => {
    const query = request.query as unknown as z.infer<typeof searchPlayerDirectoryQuerySchema>;
    const result = await directory.search(query);
    collection(response, result.items, result.pagination);
  });
  router.post('/players', validate('body', createPlayerRequestSchema), community({ in: 'body', field: 'communityId' }), idem, async (request, response) => success(response, await directory.create(request.body, request.principal!), 201));
  router.get('/players/:id', validate('params', idParams), validate('query', actingCommunityQuerySchema), acting, async (request, response) => success(response, await directory.get(String(request.params.id), request.communityId!)));
  router.patch('/players/:id', validate('params', idParams), validate('query', actingCommunityQuerySchema), validate('body', updatePlayerRequestSchema), acting, async (request, response) => success(response, await directory.updateShared(String(request.params.id), request.communityId!, request.body)));
  router.post('/players/:id/affiliations', validate('params', idParams), validate('query', actingCommunityQuerySchema), validate('body', addPlayerAffiliationRequestSchema), acting, idem, async (request, response) => success(response, await directory.addAffiliation(String(request.params.id), request.communityId!, request.body, request.principal!)));
  router.post('/players/:id/affiliations/:affiliationId/end', validate('params', affiliationParams), validate('query', actingCommunityQuerySchema), acting, async (request, response) => success(response, await directory.endAffiliation(String(request.params.id), String(request.params.affiliationId), request.communityId!)));
  router.get('/communities/:communityId/player-profiles/:playerId', validate('params', profileParams), community('communityId'), async (request, response) => success(response, await directory.getProfile(request.communityId!, String(request.params.playerId))));
  router.put('/communities/:communityId/player-profiles/:playerId', validate('params', profileParams), validate('body', upsertCommunityPlayerProfileRequestSchema), community('communityId'), async (request, response) => success(response, await directory.upsertProfile(request.communityId!, String(request.params.playerId), request.body)));
  router.get('/clubs', validate('query', searchClubsQuerySchema), acting, async (request, response) => {
    const query = request.query as unknown as z.infer<typeof searchClubsQuerySchema>;
    const result = await directory.searchClubs(query);
    collection(response, result.items, result.pagination);
  });
  router.post('/clubs', validate('body', createClubRequestSchema), community({ in: 'body', field: 'communityId' }), idem, async (request, response) => success(response, await directory.createClub(request.body, request.principal!), 201));

  router.get('/categories/:id/registrations', validate('params', idParams), validate('query', listRegistrationsQuerySchema), tenant('category'), async (request, response) => collection(response, await registrations.listRegistrations(String(request.params.id), request.query)));
  router.post('/categories/:id/registrations', validate('params', idParams), validate('body', createRegistrationRequestSchema), tenant('category'), async (request, response) => success(response, await registrations.createRegistration(String(request.params.id), request.body), 201));
  router.patch('/registrations/:id', validate('params', idParams), validate('body', updateRegistrationRequestSchema), tenant('registration'), async (request, response) => success(response, await registrations.updateRegistration(String(request.params.id), request.body)));
  router.post('/registrations/:id/confirm', validate('params', idParams), validate('body', confirmRegistrationRequestSchema), tenant('registration'), idem, async (request, response) => success(response, await registrations.confirmRegistration(String(request.params.id), request.body, request.principal!, request.requestId)));
  router.post('/registrations/:id/refresh-snapshot', validate('params', idParams), tenant('registration'), async (request, response) => success(response, await registrations.refreshRegistrationSnapshot(String(request.params.id))));
  router.post('/registrations/:id/reject', validate('params', idParams), validate('body', rejectRegistrationRequestSchema), tenant('registration'), async (request, response) => success(response, await registrations.setRegistrationStatus(String(request.params.id), 'REJECTED', request.principal!, request.body, request.requestId)));
  router.post('/registrations/:id/waitlist', validate('params', idParams), tenant('registration'), async (request, response) => success(response, await registrations.setRegistrationStatus(String(request.params.id), 'WAITLISTED', request.principal!, undefined, request.requestId)));
  router.delete('/registrations/:id', validate('params', idParams), tenant('registration'), async (request, response) => success(response, await registrations.setRegistrationStatus(String(request.params.id), 'CANCELLED', request.principal!, undefined, request.requestId)));

  router.get('/categories/:id/teams', validate('params', idParams), tenant('category'), async (request, response) => collection(response, await registrations.listTeams(String(request.params.id), true)));
  router.post('/categories/:id/teams', validate('params', idParams), validate('body', createTeamRosterRequestSchema), tenant('category'), idem, async (request, response) => success(response, await registrations.createTeamRoster(String(request.params.id), request.body, request.principal!, request.requestId), 201));
  router.put('/teams/:id/roster', validate('params', idParams), validate('body', replaceTeamRosterRequestSchema), tenant('team'), idem, async (request, response) => success(response, await registrations.replaceTeamRoster(String(request.params.id), request.body, request.principal!, request.requestId)));
  // A pair's players replaced in place (singles/doubles): the team, its matches and results stay.
  router.post('/teams/:id/players', validate('params', idParams), validate('body', replaceTeamPlayersRequestSchema), tenant('team'), idem, async (request, response) => success(response, await registrations.replaceTeamPlayers(String(request.params.id), request.body, request.principal!, request.requestId)));
  router.patch('/teams/:id', validate('params', idParams), validate('body', updateTeamRequestSchema), tenant('team'), async (request, response) => success(response, await registrations.updateTeam(String(request.params.id), request.body)));
  router.post('/teams/:id/withdraw', validate('params', idParams), validate('body', withdrawTeamRequestSchema), tenant('team'), idem, async (request, response) => success(response, await registrations.withdrawTeam(String(request.params.id), request.body, request.principal!, false, request.requestId)));
  router.post('/teams/:id/disqualify', validate('params', idParams), validate('body', withdrawTeamRequestSchema), tenant('team'), idem, async (request, response) => success(response, await registrations.withdrawTeam(String(request.params.id), request.body, request.principal!, true, request.requestId)));
  router.post('/categories/:id/teams/seeds', validate('params', idParams), validate('body', assignSeedsRequestSchema), tenant('category'), idem, async (request, response) => collection(response, await registrations.assignSeeds(String(request.params.id), request.body)));

  router.get('/categories/:id/stages', validate('params', idParams), tenant('category'), async (request, response) => collection(response, await stages.listStages(String(request.params.id))));
  router.post('/categories/:id/stages', validate('params', idParams), validate('body', createStagePlanRequestSchema), tenant('category'), idem, async (request, response) => collection(response, await stages.createStagePlan(String(request.params.id), request.body)));
  router.post('/stages/:id/preview-draw', validate('params', idParams), validate('body', executeDrawRequestSchema), tenant('stage'), async (request, response) => success(response, await stages.previewDraw(String(request.params.id), request.body)));
  router.post('/stages/:id/activate', validate('params', idParams), validate('body', executeDrawRequestSchema), tenant('stage'), idem, async (request, response) => success(response, await stages.activate(String(request.params.id), request.body, request.principal!, request.requestId)));
  router.post('/stages/:id/complete', validate('params', idParams), tenant('stage'), idem, async (request, response) => success(response, await stages.complete(String(request.params.id), request.principal!, request.requestId)));
  router.post('/stages/:id/reset', validate('params', idParams), validate('body', resetStageRequestSchema), tenant('stage'), idem, async (request, response) => success(response, await stages.reset(String(request.params.id), request.body, request.principal!, request.requestId)));
  router.get('/stages/:id/groups', validate('params', idParams), tenant('stage'), async (request, response) => collection(response, await stages.groups(String(request.params.id))));
  router.put('/stages/:id/fixture-order', validate('params', idParams), validate('body', reorderGroupFixturesRequestSchema), tenant('stage'), idem, async (request, response) => success(response, await stages.reorderFixtures(String(request.params.id), request.body, request.principal!, request.requestId)));
  router.patch('/groups/:groupId/memberships', validate('params', groupParams), validate('body', updateGroupMembershipsRequestSchema), tenant('group', 'groupId'), idem, async (request, response) => collection(response, await stages.updateMemberships(String(request.params.groupId), request.body, request.principal!, request.requestId)));
  router.post('/groups/:groupId/tie-break', validate('params', groupParams), validate('body', recordTieBreakRequestSchema), tenant('group', 'groupId'), idem, async (request, response) => success(response, await standings.recordTieBreak(String(request.params.groupId), request.body, request.principal!, request.requestId)));
  router.post('/categories/:id/standings/recompute', validate('params', idParams), tenant('category'), idem, async (request, response) => success(response, await standings.recompute(String(request.params.id))));
  router.get('/categories/:id/qualification', validate('params', idParams), tenant('category'), async (request, response) => success(response, await standings.qualification(String(request.params.id))));
  // Organiser views of the same data the public routes serve, available before the tournament is published.
  router.get('/categories/:id/standings', validate('params', idParams), tenant('category'), async (request, response) => success(response, await standings.standings(String(request.params.id))));
  router.get('/categories/:id/bracket', validate('params', idParams), tenant('category'), async (request, response) => {
    const view = await standings.bracket(String(request.params.id));
    success(response, { categoryId: view.categoryId, bracket: view.bracket, matches: view.matches, championTeamId: view.championTeamId });
  });
  router.post('/stages/:id/bracket/preview', validate('params', idParams), validate('body', generateBracketRequestSchema), tenant('stage'), async (request, response) => success(response, await stages.previewBracket(String(request.params.id), request.body)));
  router.post('/stages/:id/bracket/generate', validate('params', idParams), validate('body', generateBracketRequestSchema), tenant('stage'), idem, async (request, response) => success(response, await stages.generateBracket(String(request.params.id), request.body, request.principal!, request.requestId)));
  router.patch('/bracket-slots/:id', validate('params', idParams), validate('body', updateBracketSlotRequestSchema), tenant('bracketSlot'), idem, async (request, response) => success(response, await stages.updateBracketSlot(String(request.params.id), request.body, request.principal!, request.requestId)));
  router.post('/brackets/:id/recompute', validate('params', idParams), validate('body', recomputeBracketRequestSchema), tenant('bracket'), idem, async (request, response) => success(response, await stages.recomputeBracket(String(request.params.id), request.body.reason, request.principal!, request.requestId)));

  router.get(
    '/matches',
    validate('query', listMatchesQuerySchema),
    // Every field in `listMatchesQuerySchema` that identifies an owning resource is
    // optional (the query is a set of alternative filter shapes, not a single required
    // one — see apps/web's matches-view and stages-workspace, which call this with
    // different subsets: tournamentId+status, categoryId alone, or stageId alone).
    // Tenant resolution tries them in specificity order and uses whichever is present.
    (request, response, next) => {
      const query = request.query as Record<string, unknown>;
      // Filters are ANDed, so whichever identifier is checked, rows of another tenant
      // can never match the remaining filters.
      const source = (['tournamentId', 'categoryId', 'stageId', 'groupId', 'courtId', 'parentMatchId'] as const)
        .map((field) => ({ field, kind: { tournamentId: 'tournament', categoryId: 'category', stageId: 'stage', groupId: 'group', courtId: 'court', parentMatchId: 'match' }[field] as Parameters<typeof requireTenantAdmin>[1] }))
        .find(({ field }) => typeof query[field] === 'string');
      const resolved = source === undefined
        ? tenant('tournament', { in: 'query', field: 'tournamentId' }) // no identifier at all: fails with a clear "tournamentId is required"
        : tenant(source.kind, { in: 'query', field: source.field });
      resolved(request, response, next);
    },
    async (request, response) => collection(response, await matches.list(request.query)),
  );
  router.get('/matches/:id', validate('params', idParams), tenant('match'), async (request, response) => success(response, await matches.get(String(request.params.id), true)));
  router.get('/matches/:id/scoresheet', validate('params', idParams), tenant('match'), async (request, response) => success(response, await matches.scoresheet(String(request.params.id))));
  router.patch('/matches/:id/schedule', validate('params', idParams), validate('body', scheduleMatchRequestSchema), tenant('match'), async (request, response) => success(response, await matches.schedule(String(request.params.id), request.body)));
  router.post('/matches/:id/relay', validate('params', idParams), validate('body', relayCommandRequestSchema), tenant('match'), idem, async (request, response) => success(response, await matches.relayCommand(String(request.params.id), relayCommandRequestSchema.parse(request.body), request.principal!, true, request.requestId)));
  router.put('/matches/:id/lineup', validate('params', idParams), validate('body', setRubberLineupRequestSchema), tenant('match'), idem, async (request, response) => success(response, await matches.setLineup(String(request.params.id), request.body, request.principal!, request.requestId)));
  router.post('/matches/:id/assign-scorer', validate('params', idParams), validate('body', assignScorerRequestSchema), tenant('match'), async (request, response) => success(response, await matches.assignScorer(String(request.params.id), request.body)));
  router.post('/matches/:id/cancel', validate('params', idParams), validate('body', cancelMatchRequestSchema), tenant('match'), async (request, response) => success(response, await matches.cancel(String(request.params.id), request.body.reason, request.principal!, request.requestId)));
  router.post('/matches/:id/correct', validate('params', idParams), validate('body', correctMatchRequestSchema), tenant('match'), idem, async (request, response) => success(response, await matches.correct(String(request.params.id), request.body, request.principal!, request.requestId)));
  router.post('/matches/:id/reopen', validate('params', idParams), validate('body', reopenMatchRequestSchema), tenant('match'), async (request, response) => success(response, await matches.reopen(String(request.params.id), request.body.reason, request.principal!, request.requestId)));
  router.post('/matches/:id/reset-result', validate('params', idParams), validate('body', resetMatchResultRequestSchema), tenant('match'), idem, async (request, response) => success(response, await matches.resetResult(String(request.params.id), request.body.reason, request.principal!, request.requestId)));
  router.post('/categories/:id/reset-results', validate('params', idParams), validate('body', resetCategoryResultsRequestSchema), tenant('category'), idem, async (request, response) => success(response, await matches.resetCategoryResults(String(request.params.id), request.body.reason, request.principal!, request.requestId)));
  router.post('/matches/:id/remove', validate('params', idParams), validate('body', removeMatchRequestSchema), tenant('match'), idem, async (request, response) => success(response, await matches.removeMatch(String(request.params.id), request.body.reason, request.principal!, request.requestId)));
  router.post('/categories/:id/remove-unplayed', validate('params', idParams), validate('body', removeUnplayedMatchesRequestSchema), tenant('category'), idem, async (request, response) => success(response, await matches.removeUnplayed(String(request.params.id), request.body.reason, request.principal!, request.requestId)));
  router.post('/categories/:id/schedule/auto', validate('params', idParams), validate('body', autoScheduleRequestSchema), tenant('category'), idem, async (request, response) => collection(response, await matches.autoSchedule(String(request.params.id), request.body)));
  router.post('/tournaments/:id/schedule/auto/preview', validate('params', idParams), validate('body', autoScheduleTournamentRequestSchema), tenant('tournament'), async (request, response) => success(response, await matches.autoScheduleTournament(String(request.params.id), request.body, false)));
  router.post('/tournaments/:id/schedule/auto', validate('params', idParams), validate('body', autoScheduleTournamentRequestSchema), tenant('tournament'), idem, async (request, response) => success(response, await matches.autoScheduleTournament(String(request.params.id), request.body, true)));
  // Match desk: call a waiting match to a court; that court's phone shows it at once.
  // Logos for the waiting screen of the court monitors.
  router.get('/tournaments/:id/logos', validate('params', idParams), tenant('tournament'), async (request, response) => collection(response, await logos.list(String(request.params.id))));
  router.post('/tournaments/:id/logos', validate('params', idParams), validate('body', uploadTournamentLogoRequestSchema), tenant('tournament'), async (request, response) => collection(response, await logos.upload(String(request.params.id), request.body, request.principal!, request.requestId)));
  router.put('/tournaments/:id/logos/order', validate('params', idParams), validate('body', orderTournamentLogosRequestSchema), tenant('tournament'), async (request, response) => collection(response, await logos.order(String(request.params.id), request.body.ids, request.principal!, request.requestId)));
  router.delete('/tournaments/:id/logos/:logoId', validate('params', idParams.extend({ logoId: entityIdSchema })), tenant('tournament'), async (request, response) => collection(response, await logos.remove(String(request.params.id), String(request.params.logoId), request.principal!, request.requestId)));
  router.get('/tournaments/:id/public-live', validate('params', idParams), tenant('tournament'), async (request, response) => success(response, await publicLive.get(String(request.params.id))));
  router.put('/tournaments/:id/public-live', validate('params', idParams), validate('body', updatePublicLiveRequestSchema), tenant('tournament'), async (request, response) => success(response, await publicLive.update(String(request.params.id), request.body, request.principal!, request.requestId)));
  router.get('/tournaments/:id/call-desk', validate('params', idParams), tenant('tournament'), async (request, response) => success(response, await matches.callDesk(String(request.params.id))));
  router.post('/matches/:id/call', validate('params', idParams), validate('body', callMatchRequestSchema), tenant('match'), async (request, response) => success(response, await matches.call(String(request.params.id), request.body.courtId)));
  router.post('/matches/:id/queue', validate('params', idParams), validate('body', callMatchRequestSchema), tenant('match'), async (request, response) => success(response, await matches.queue(String(request.params.id), request.body.courtId)));
  router.post('/matches/:id/unqueue', validate('params', idParams), tenant('match'), async (request, response) => success(response, await matches.unqueue(String(request.params.id))));
  router.post('/matches/:id/uncall', validate('params', idParams), tenant('match'), async (request, response) => success(response, await matches.uncall(String(request.params.id))));
  router.post('/matches/:id/walkover', validate('params', idParams), validate('body', reportWalkoverRequestSchema), tenant('match'), idem, async (request, response) => success(response, await matches.walkoverAtDesk(String(request.params.id), request.body.walkoverAgainstTeamId, request.body.expectedRevision, request.principal!, request.requestId)));
  // An order of play exported from Tournament Planner (PBSI): preview, then import.
  router.post('/tournaments/:id/schedule-import/preview', validate('params', idParams), validate('body', scheduleImportRequestSchema), tenant('tournament'), async (request, response) => success(response, await scheduleImport.preview(String(request.params.id), request.body)));
  router.post('/tournaments/:id/schedule-import', validate('params', idParams), validate('body', scheduleImportRequestSchema), tenant('tournament'), idem, async (request, response) => success(response, await scheduleImport.commit(String(request.params.id), request.body, request.principal!, request.requestId)));

  // A draw's participants (PBSI's per-event sheets): preview, then import.
  router.post('/tournaments/:id/participant-import/preview', validate('params', idParams), validate('body', participantImportRequestSchema), tenant('tournament'), async (request, response) => success(response, await participantImport.preview(String(request.params.id), request.body, request.principal!)));
  router.post('/tournaments/:id/participant-import', validate('params', idParams), validate('body', participantImportRequestSchema), tenant('tournament'), idem, async (request, response) => success(response, await participantImport.commit(String(request.params.id), request.body, request.principal!, request.requestId)));

  // Shuttles: the rules, the recap of every counted match and team, validation and payments.
  router.get('/tournaments/:id/shuttles', validate('params', idParams), tenant('tournament'), async (request, response) => success(response, await shuttles.report(String(request.params.id))));
  router.put('/tournaments/:id/shuttles/rules', validate('params', idParams), validate('body', updateShuttleRulesRequestSchema), tenant('tournament'), async (request, response) => success(response, await shuttles.updateRules(String(request.params.id), request.body.rules, request.principal!, request.requestId)));
  router.put('/categories/:id/shuttles/rules', validate('params', idParams), validate('body', updateCategoryShuttleRequestSchema), tenant('category'), async (request, response) => success(response, await shuttles.updateCategoryOverride(String(request.params.id), request.body.override, request.principal!, request.requestId)));
  router.put('/matches/:id/shuttles', validate('params', idParams), validate('body', setShuttlesRequestSchema), tenant('match'), async (request, response) => success(response, await shuttles.verify(String(request.params.id), request.body.count, request.principal!, request.requestId)));
  router.post('/tournaments/:id/shuttles/payments', validate('params', idParams), validate('body', recordShuttlePaymentRequestSchema), tenant('tournament'), idem, async (request, response) => success(response, await shuttles.recordPayment(String(request.params.id), request.body, request.principal!, request.requestId), 201));
  router.post('/tournaments/:id/shuttles/reset', validate('params', idParams), validate('body', resetShuttlesRequestSchema), tenant('tournament'), idem, async (request, response) => success(response, await shuttles.resetTournament(String(request.params.id), request.body.reason, request.principal!, request.requestId)));
  router.delete('/tournaments/:id/shuttles/payments/:paymentId', validate('params', paymentParams), tenant('tournament'), async (request, response) => success(response, await shuttles.deletePayment(String(request.params.id), String(request.params.paymentId), request.principal!, request.requestId)));

  router.get('/tournaments/:id/courts', validate('params', idParams), tenant('tournament'), async (request, response) => collection(response, await tournaments.listCourts(String(request.params.id))));
  router.post('/tournaments/:id/courts', validate('params', idParams), validate('body', createCourtRequestSchema), tenant('tournament'), async (request, response) => success(response, await tournaments.createCourt(String(request.params.id), request.body), 201));
  router.patch('/courts/:id', validate('params', idParams), validate('body', updateCourtRequestSchema), tenant('court'), async (request, response) => success(response, await tournaments.updateCourt(String(request.params.id), request.body)));
  router.post('/courts/:id/referee-call/resolve', validate('params', idParams), tenant('court'), async (request, response) => success(response, await matches.resolveRefereeCall(String(request.params.id))));
  router.delete('/courts/:id', validate('params', idParams), tenant('court'), async (request, response) => { await tournaments.deleteCourt(String(request.params.id)); success(response, { deleted: true }); });

  router.post('/users/:id/assignments', validate('params', idParams), validate('body', createScorerAssignmentRequestSchema), tenant('tournament', { in: 'body', field: 'tournamentId' }), async (request, response) => success(response, await users.assign(String(request.params.id), request.body, request.communityId!), 201));
  router.get('/audit', validate('query', auditQuery), tenant('tournament', { in: 'query', field: 'tournamentId' }), async (request, response) => collection(response, await tournaments.audit(request.query)));

  // TMS registration app: list its active events, preview a sync, and run it. The acting
  // community (query or body `communityId`) receives the tournament; OWNER/ADMIN only.
  router.get('/integrations/tms/events', validate('query', tmsEventsQuerySchema), community({ in: 'query', field: 'communityId' }), async (request, response) => collection(response, await tms.listEvents(request.communityId!)));
  router.post('/integrations/tms/events/:eventId/preview', validate('params', tmsEventParams), validate('body', tmsSyncRequestSchema), community({ in: 'body', field: 'communityId' }), async (request, response) => success(response, await tms.preview(request.communityId!, Number(request.params.eventId), request.principal!)));
  router.post('/integrations/tms/events/:eventId/sync', validate('params', tmsEventParams), validate('body', tmsSyncRequestSchema), community({ in: 'body', field: 'communityId' }), idem, async (request, response) => success(response, await tms.sync(request.communityId!, Number(request.params.eventId), request.principal!, request.requestId)));

  return router;
}
