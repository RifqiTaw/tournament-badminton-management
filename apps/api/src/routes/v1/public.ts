import {
  assignedMatchesQuerySchema,
  entityIdSchema,
  listMatchesQuerySchema,
  listTournamentsQuerySchema,
  scheduleQuerySchema,
  slugSchema,
} from '@tournament/contracts';
import { Router } from 'express';
import { z } from 'zod';

import type { MatchService } from '../../application/match-service.js';
import type { PublicLiveService } from '../../application/public-live-service.js';
import type { RegistrationService } from '../../application/registration-service.js';
import type { StageService } from '../../application/stage-service.js';
import type { StandingsService } from '../../application/standings-service.js';
import type { TournamentService } from '../../application/tournament-service.js';
import { collection, success } from '../../http/responses.js';
import { validate } from '../../middleware/validation.js';

const slugParams = z.object({ slug: slugSchema });
const categoryParams = z.object({ categoryId: entityIdSchema });
const idParams = z.object({ id: entityIdSchema });

export function publicRoutes(
  tournaments: TournamentService,
  registrations: RegistrationService,
  stages: StageService,
  standings: StandingsService,
  matchService: MatchService,
  publicLive: PublicLiveService,
) {
  const router = Router();
  const requirePublishedCategory = async (categoryId: string) => {
    await tournaments.getCategory(categoryId);
  };
  router.get('/tournaments', validate('query', listTournamentsQuerySchema), async (request, response) => {
    collection(response, await tournaments.listTournaments(request.query, true));
  });
  router.get('/tournaments/:slug', validate('params', slugParams), async (request, response) => {
    success(response, await tournaments.getTournamentBySlug(String(request.params.slug)));
  });
  router.get('/tournaments/:slug/categories', validate('params', slugParams), async (request, response) => {
    const tournament = await tournaments.getTournamentBySlug(String(request.params.slug));
    collection(response, await tournaments.listCategories(tournament.id));
  });
  router.get('/tournaments/:slug/schedule', validate('params', slugParams), validate('query', scheduleQuerySchema), async (request, response) => {
    const tournament = await tournaments.getTournamentBySlug(String(request.params.slug));
    collection(response, await publicLive.redact(tournament.id, await matchService.list({ tournamentId: tournament.id, ...request.query })));
  });
  router.get('/tournaments/:slug/teams', validate('params', slugParams), async (request, response) => {
    const tournament = await tournaments.getTournamentBySlug(String(request.params.slug));
    const categories = await tournaments.listCategories(tournament.id);
    collection(response, (await Promise.all(categories.map((category) => registrations.listTeams(category.id, false)))).flat());
  });
  router.get('/tournaments/:slug/live', validate('params', slugParams), publicLive.gateTournamentLive, async (request, response) => {
    const tournament = await tournaments.getTournamentBySlug(String(request.params.slug));
    collection(response, await matchService.liveDetails(tournament.id));
  });
  router.get('/categories/:categoryId', validate('params', categoryParams), async (request, response) => {
    success(response, await tournaments.getCategory(String(request.params.categoryId)));
  });
  router.get('/categories/:categoryId/teams', validate('params', categoryParams), async (request, response) => {
    const categoryId = String(request.params.categoryId);
    await requirePublishedCategory(categoryId);
    collection(response, await registrations.listTeams(categoryId, false));
  });
  router.get('/categories/:categoryId/stages', validate('params', categoryParams), async (request, response) => {
    const categoryId = String(request.params.categoryId);
    await requirePublishedCategory(categoryId);
    collection(response, await stages.listStages(categoryId, false));
  });
  router.get('/categories/:categoryId/groups', validate('params', categoryParams), async (request, response) => {
    const categoryId = String(request.params.categoryId);
    await requirePublishedCategory(categoryId);
    const stageRows = await stages.listStages(categoryId);
    const groupStage = stageRows.find((stage) => stage.type === 'GROUP');
    collection(response, groupStage === undefined ? [] : await stages.groups(groupStage.id));
  });
  router.get('/categories/:categoryId/standings', validate('params', categoryParams), async (request, response) => {
    const categoryId = String(request.params.categoryId);
    await requirePublishedCategory(categoryId);
    success(response, await standings.standings(categoryId));
  });
  router.get('/categories/:categoryId/matches', validate('params', categoryParams), validate('query', listMatchesQuerySchema.partial()), async (request, response) => {
    const categoryId = String(request.params.categoryId);
    const category = await tournaments.getCategory(categoryId);
    collection(response, await publicLive.redact(category.tournamentId, await matchService.list({ ...request.query, categoryId })));
  });
  router.get('/categories/:categoryId/bracket', validate('params', categoryParams), async (request, response) => {
    const categoryId = String(request.params.categoryId);
    const category = await tournaments.getCategory(categoryId);
    const view = await standings.bracket(categoryId);
    success(response, { categoryId: view.categoryId, bracket: view.bracket, matches: await publicLive.redact(category.tournamentId, view.matches), championTeamId: view.championTeamId });
  });
  router.get('/categories/:categoryId/champion', validate('params', categoryParams), async (request, response) => {
    const categoryId = String(request.params.categoryId);
    await requirePublishedCategory(categoryId);
    success(response, await standings.champion(categoryId));
  });
  router.get('/matches/:id', validate('params', idParams), publicLive.gateMatchLive, async (request, response) => {
    const id = String(request.params.id);
    success(response, await publicLive.redactMatch(id, await matchService.get(id)));
  });
  void assignedMatchesQuerySchema;
  return router;
}
