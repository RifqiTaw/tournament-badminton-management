import {
  scoresheetSchema,
  adminCategoryDetailSchema,
  adminMatchDetailSchema,
  adminStageSchema,
  adminTeamSchema,
  adminTournamentDetailSchema,
  tournamentViewersSchema,
  autoSchedulePlanSchema,
  bracketPreviewSchema,
  removeMatchesResponseSchema,
  resetResultsResponseSchema,
  callDeskSchema,
  refereeCallStateSchema,
  publicLiveStateSchema,
  tournamentLogoSchema,
  type UploadTournamentLogoRequest,
  type UpdatePublicLiveRequest,
  shuttlePaymentSchema,
  shuttleReportSchema,
  scheduleImportPlanSchema,
  participantImportPlanSchema,
  applyScoringResultSchema,
  bracketViewSchema,
  categoryStandingsSchema,
  clubSummarySchema,
  communityPlayerPrivateProfileSchema,
  configurationValidationResultSchema,
  courtSchema,
  drawResultSchema,
  groupSchema,
  matchSummarySchema,
  playerDirectoryDetailSchema,
  playerDirectorySummarySchema,
  qualificationResultSchema,
  registrationSchema,
  stageSchema,
  teamSchema,
  tournamentConfigurationSchema,
  tournamentSummarySchema,
  tmsEventSummarySchema,
  tmsSyncPlanSchema,
  withdrawalPlanSchema,
  type AddPlayerAffiliationInput,
  type ShuttleOverride,
  type ShuttleRules,
  type AssignScorerRequest,
  type AutoScheduleRequest,
  type AutoScheduleTournamentRequest,
  type CancelTournamentRequest,
  type CreateCategoryRequest,
  type CreateClubRequest,
  type CreateCourtRequest,
  type CreatePlayerInput,
  type CreateRegistrationRequest,
  type CreateStagePlanRequest,
  type CreateTeamRosterRequest,
  type CreateTournamentRequest,
  type ExecuteDrawRequest,
  type GenerateBracketRequest,
  type GroupResultsPolicy,
  type ListMatchesQuery,
  type ListRegistrationsQuery,
  type RecordTieBreakRequest,
  type ReplaceTeamPlayersRequest,
  type ReplaceTeamRosterRequest,
  type ScheduleImportRequest,
  type ParticipantImportRequest,
  type ScheduleMatchRequest,
  type SetRubberLineupRequest,
  type SearchClubsInput,
  type SearchPlayerDirectoryInput,
  type TournamentConfiguration,
  type UpdateCategoryRequest,
  type UpdateCourtRequest,
  type UpdatePlayerRequest,
  type UpdateTeamRequest,
  type UpdateTournamentRequest,
  type UpsertCommunityPlayerProfileRequest,
  type CorrectMatchRequest,
} from "@tournament/contracts";
import { z } from "zod";

import type { ApiClient } from "./client";

/** A draw of a few hundred players is read and written in one request: allow it time. */
const IMPORT_TIMEOUT_MS = 120_000;

const deletedSchema = z.object({ deleted: z.literal(true) });
const stageActivationSchema = z.object({
  stage: adminStageSchema,
  draw: drawResultSchema.nullable(),
});

function queryString(
  values: Record<string, string | number | undefined>,
): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(values))
    if (value !== undefined && value !== "") query.set(key, String(value));
  const suffix = query.toString();
  return suffix === "" ? "" : `?${suffix}`;
}

function idempotentHeaders(): HeadersInit {
  return { "Idempotency-Key": crypto.randomUUID() };
}

export const adminApi = {
  tournaments: {
    list: (
      api: ApiClient,
      query: { communityId: string; status?: string; q?: string },
    ) =>
      api.collection(
        `/admin/tournaments${queryString(query)}`,
        tournamentSummarySchema,
        { auth: true },
      ),
    get: async (api: ApiClient, id: string) =>
      (
        await api.request(
          `/admin/tournaments/${id}`,
          adminTournamentDetailSchema,
          { auth: true },
        )
      ).data,
    /** People with the tournament's public pages open right now. */
    viewers: async (api: ApiClient, id: string) =>
      (
        await api.request(
          `/admin/tournaments/${id}/viewers`,
          tournamentViewersSchema,
          { auth: true },
        )
      ).data.count,
    create: async (api: ApiClient, body: CreateTournamentRequest) =>
      (
        await api.request("/admin/tournaments", adminTournamentDetailSchema, {
          method: "POST",
          body,
          auth: true,
        })
      ).data,
    update: async (api: ApiClient, id: string, body: UpdateTournamentRequest) =>
      (
        await api.request(
          `/admin/tournaments/${id}`,
          adminTournamentDetailSchema,
          { method: "PATCH", body, auth: true },
        )
      ).data,
    remove: (api: ApiClient, id: string) =>
      api.request(`/admin/tournaments/${id}`, deletedSchema, {
        method: "DELETE",
        auth: true,
      }),
    /** "Hapus permanen": a cancelled tournament with everything in it. */
    purge: (api: ApiClient, id: string, reason: string) =>
      api.request(`/admin/tournaments/${id}/purge`, deletedSchema, {
        method: "POST",
        body: { reason },
        headers: idempotentHeaders(),
        auth: true,
      }),
    transition: async (
      api: ApiClient,
      id: string,
      action: "publish" | "close-registration" | "start" | "complete",
      body?: never,
    ) =>
      (
        await api.request(
          `/admin/tournaments/${id}/${action}`,
          adminTournamentDetailSchema,
          { method: "POST", body, headers: idempotentHeaders(), auth: true },
        )
      ).data,
    cancel: async (api: ApiClient, id: string, body: CancelTournamentRequest) =>
      (
        await api.request(
          `/admin/tournaments/${id}/cancel`,
          adminTournamentDetailSchema,
          { method: "POST", body, headers: idempotentHeaders(), auth: true },
        )
      ).data,
    reopen: async (api: ApiClient, id: string, body: CancelTournamentRequest) =>
      (
        await api.request(
          `/admin/tournaments/${id}/reopen`,
          adminTournamentDetailSchema,
          { method: "POST", body, headers: idempotentHeaders(), auth: true },
        )
      ).data,
  },
  categories: {
    list: (api: ApiClient, tournamentId: string) =>
      api.collection(
        `/admin/tournaments/${tournamentId}/categories`,
        adminCategoryDetailSchema,
        { auth: true },
      ),
    get: async (api: ApiClient, id: string) =>
      (
        await api.request(
          `/admin/categories/${id}`,
          adminCategoryDetailSchema,
          { auth: true },
        )
      ).data,
    create: async (
      api: ApiClient,
      tournamentId: string,
      body: CreateCategoryRequest,
    ) =>
      (
        await api.request(
          `/admin/tournaments/${tournamentId}/categories`,
          adminCategoryDetailSchema,
          { method: "POST", body, auth: true },
        )
      ).data,
    update: async (api: ApiClient, id: string, body: UpdateCategoryRequest) =>
      (
        await api.request(
          `/admin/categories/${id}`,
          adminCategoryDetailSchema,
          { method: "PATCH", body, auth: true },
        )
      ).data,
    configuration: async (api: ApiClient, id: string) =>
      (
        await api.request(
          `/admin/categories/${id}/configuration`,
          tournamentConfigurationSchema,
          { auth: true },
        )
      ).data,
    validate: async (
      api: ApiClient,
      id: string,
      configuration: TournamentConfiguration,
      teamCount?: number,
    ) =>
      (
        await api.request(
          `/admin/categories/${id}/validate`,
          configurationValidationResultSchema,
          { method: "POST", body: { configuration, teamCount }, auth: true },
        )
      ).data,
    saveConfiguration: async (
      api: ApiClient,
      id: string,
      configuration: TournamentConfiguration,
    ) =>
      (
        await api.request(
          `/admin/categories/${id}/configuration`,
          tournamentConfigurationSchema,
          {
            method: "PUT",
            body: { configuration },
            headers: idempotentHeaders(),
            auth: true,
          },
        )
      ).data,
    applyScoringToAll: async (api: ApiClient, id: string) =>
      (
        await api.request(
          `/admin/categories/${id}/configuration/apply-scoring`,
          applyScoringResultSchema,
          { method: "POST", headers: idempotentHeaders(), auth: true },
        )
      ).data,
    overrideConfiguration: async (
      api: ApiClient,
      id: string,
      configuration: TournamentConfiguration,
      reason: string,
    ) =>
      (
        await api.request(
          `/admin/categories/${id}/configuration/override`,
          tournamentConfigurationSchema,
          {
            method: "POST",
            body: { configuration, reason },
            headers: idempotentHeaders(),
            auth: true,
          },
        )
      ).data,
  },
  /**
   * The global player directory. `communityId` is always the ACTING community (the one
   * the caller administers), never "the player's community" — players belong to none.
   */
  players: {
    search: (api: ApiClient, query: SearchPlayerDirectoryInput) =>
      api.collection(
        `/admin/players${queryString(query)}`,
        playerDirectorySummarySchema,
        { auth: true },
      ),
    get: async (api: ApiClient, id: string, communityId: string) =>
      (
        await api.request(
          `/admin/players/${id}${queryString({ communityId })}`,
          playerDirectoryDetailSchema,
          { auth: true },
        )
      ).data,
    /** Reuse the same `idempotencyKey` when retrying so a retry cannot create a second player. */
    create: async (
      api: ApiClient,
      body: CreatePlayerInput,
      idempotencyKey: string,
    ) =>
      (
        await api.request("/admin/players", playerDirectoryDetailSchema, {
          method: "POST",
          body,
          headers: { "Idempotency-Key": idempotencyKey },
          auth: true,
        })
      ).data,
    update: async (
      api: ApiClient,
      id: string,
      communityId: string,
      body: UpdatePlayerRequest,
    ) =>
      (
        await api.request(
          `/admin/players/${id}${queryString({ communityId })}`,
          playerDirectoryDetailSchema,
          { method: "PATCH", body, auth: true },
        )
      ).data,
    addAffiliation: async (
      api: ApiClient,
      id: string,
      communityId: string,
      body: AddPlayerAffiliationInput,
    ) =>
      (
        await api.request(
          `/admin/players/${id}/affiliations${queryString({ communityId })}`,
          playerDirectoryDetailSchema,
          { method: "POST", body, headers: idempotentHeaders(), auth: true },
        )
      ).data,
    endAffiliation: async (
      api: ApiClient,
      id: string,
      affiliationId: string,
      communityId: string,
    ) =>
      (
        await api.request(
          `/admin/players/${id}/affiliations/${affiliationId}/end${queryString({ communityId })}`,
          playerDirectoryDetailSchema,
          { method: "POST", auth: true },
        )
      ).data,
    profile: async (api: ApiClient, communityId: string, playerId: string) =>
      (
        await api.request(
          `/admin/communities/${communityId}/player-profiles/${playerId}`,
          communityPlayerPrivateProfileSchema,
          { auth: true },
        )
      ).data,
    saveProfile: async (
      api: ApiClient,
      communityId: string,
      playerId: string,
      body: UpsertCommunityPlayerProfileRequest,
    ) =>
      (
        await api.request(
          `/admin/communities/${communityId}/player-profiles/${playerId}`,
          communityPlayerPrivateProfileSchema,
          { method: "PUT", body, auth: true },
        )
      ).data,
  },
  clubs: {
    search: (api: ApiClient, query: SearchClubsInput) =>
      api.collection(`/admin/clubs${queryString(query)}`, clubSummarySchema, {
        auth: true,
      }),
    create: async (api: ApiClient, body: CreateClubRequest) =>
      (
        await api.request("/admin/clubs", clubSummarySchema, {
          method: "POST",
          body,
          headers: idempotentHeaders(),
          auth: true,
        })
      ).data,
  },
  registrations: {
    list: (
      api: ApiClient,
      categoryId: string,
      query: ListRegistrationsQuery = {},
    ) =>
      api.collection(
        `/admin/categories/${categoryId}/registrations${queryString(query)}`,
        registrationSchema,
        { auth: true },
      ),
    create: async (
      api: ApiClient,
      categoryId: string,
      body: CreateRegistrationRequest,
    ) =>
      (
        await api.request(
          `/admin/categories/${categoryId}/registrations`,
          registrationSchema,
          { method: "POST", body, auth: true },
        )
      ).data,
    confirm: async (api: ApiClient, id: string, teamDisplayName?: string) =>
      (
        await api.request(
          `/admin/registrations/${id}/confirm`,
          registrationSchema,
          {
            method: "POST",
            body: teamDisplayName ? { teamDisplayName } : {},
            headers: idempotentHeaders(),
            auth: true,
          },
        )
      ).data,
    refreshSnapshot: async (api: ApiClient, id: string) =>
      (
        await api.request(
          `/admin/registrations/${id}/refresh-snapshot`,
          registrationSchema,
          { method: "POST", auth: true },
        )
      ).data,
    waitlist: async (api: ApiClient, id: string) =>
      (
        await api.request(
          `/admin/registrations/${id}/waitlist`,
          registrationSchema,
          { method: "POST", auth: true },
        )
      ).data,
    reject: async (api: ApiClient, id: string, reason: string) =>
      (
        await api.request(
          `/admin/registrations/${id}/reject`,
          registrationSchema,
          { method: "POST", body: { reason }, auth: true },
        )
      ).data,
    cancel: async (api: ApiClient, id: string) =>
      (
        await api.request(`/admin/registrations/${id}`, registrationSchema, {
          method: "DELETE",
          auth: true,
        })
      ).data,
  },
  teams: {
    list: (api: ApiClient, categoryId: string) =>
      api.collection(`/admin/categories/${categoryId}/teams`, adminTeamSchema, {
        auth: true,
      }),
    createRoster: async (
      api: ApiClient,
      categoryId: string,
      body: CreateTeamRosterRequest,
    ) =>
      (
        await api.request(
          `/admin/categories/${categoryId}/teams`,
          adminTeamSchema,
          { method: "POST", body, headers: idempotentHeaders(), auth: true },
        )
      ).data,
    replaceRoster: async (
      api: ApiClient,
      id: string,
      body: ReplaceTeamRosterRequest,
    ) =>
      (
        await api.request(`/admin/teams/${id}/roster`, adminTeamSchema, {
          method: "PUT",
          body,
          headers: idempotentHeaders(),
          auth: true,
        })
      ).data,
    /** A pair's players replaced in place: the team, its matches and results stay. */
    replacePlayers: async (api: ApiClient, id: string, body: ReplaceTeamPlayersRequest) =>
      (
        await api.request(`/admin/teams/${id}/players`, adminTeamSchema, {
          method: "POST",
          body,
          headers: idempotentHeaders(),
          auth: true,
        })
      ).data,
    update: async (api: ApiClient, id: string, body: UpdateTeamRequest) =>
      (
        await api.request(`/admin/teams/${id}`, adminTeamSchema, {
          method: "PATCH",
          body,
          auth: true,
        })
      ).data,
    withdraw: async (
      api: ApiClient,
      id: string,
      reason: string,
      disqualify = false,
      /** "VOID" removes every group-stage result of the team (BWF rule); default keeps them. */
      groupResults: GroupResultsPolicy = "KEEP",
    ) =>
      (
        await api.request(
          `/admin/teams/${id}/${disqualify ? "disqualify" : "withdraw"}`,
          withdrawalPlanSchema,
          {
            method: "POST",
            body: groupResults === "VOID" ? { reason, groupResults } : { reason },
            headers: idempotentHeaders(),
            auth: true,
          },
        )
      ).data,
  },
  stages: {
    list: (api: ApiClient, categoryId: string) =>
      api.collection(
        `/admin/categories/${categoryId}/stages`,
        adminStageSchema,
        { auth: true },
      ),
    createPlan: (
      api: ApiClient,
      categoryId: string,
      body: CreateStagePlanRequest = {},
    ) =>
      api.collection(
        `/admin/categories/${categoryId}/stages`,
        adminStageSchema,
        { method: "POST", body, headers: idempotentHeaders(), auth: true },
      ),
    previewDraw: async (
      api: ApiClient,
      stageId: string,
      body: ExecuteDrawRequest = {},
    ) =>
      (
        await api.request(
          `/admin/stages/${stageId}/preview-draw`,
          drawResultSchema,
          { method: "POST", body, auth: true },
        )
      ).data,
    activate: async (
      api: ApiClient,
      stageId: string,
      body: ExecuteDrawRequest = {},
    ) =>
      (
        await api.request(
          `/admin/stages/${stageId}/activate`,
          stageActivationSchema,
          { method: "POST", body, headers: idempotentHeaders(), auth: true },
        )
      ).data,
    complete: async (api: ApiClient, stageId: string) =>
      (
        await api.request(`/admin/stages/${stageId}/complete`, stageSchema, {
          method: "POST",
          headers: idempotentHeaders(),
          auth: true,
        })
      ).data,
    /** Sets the play order of a manually ordered group stage's fixtures. */
    reorderFixtures: async (api: ApiClient, stageId: string, matchIds: string[]) =>
      (
        await api.request(
          `/admin/stages/${stageId}/fixture-order`,
          z.object({ reordered: z.number().int() }),
          { method: "PUT", body: { matchIds }, headers: idempotentHeaders(), auth: true },
        )
      ).data,
    /** Removes a stage's draw or bracket and its matches, so it can be made again. */
    reset: async (api: ApiClient, stageId: string, reason: string) =>
      (
        await api.request(`/admin/stages/${stageId}/reset`, adminStageSchema, {
          method: "POST",
          body: { reason, force: true },
          headers: idempotentHeaders(),
          auth: true,
        })
      ).data,
    groups: (api: ApiClient, stageId: string) =>
      api.collection(`/admin/stages/${stageId}/groups`, groupSchema, {
        auth: true,
      }),
    previewBracket: async (
      api: ApiClient,
      stageId: string,
      body: GenerateBracketRequest = {},
    ) =>
      (
        await api.request(
          `/admin/stages/${stageId}/bracket/preview`,
          bracketPreviewSchema,
          { method: "POST", body, auth: true },
        )
      ).data,
    generateBracket: async (
      api: ApiClient,
      stageId: string,
      body: GenerateBracketRequest = {},
    ) =>
      (
        await api.request(
          `/admin/stages/${stageId}/bracket/generate`,
          bracketViewSchema,
          { method: "POST", body, headers: idempotentHeaders(), auth: true },
        )
      ).data,
  },
  competition: {
    standings: async (api: ApiClient, categoryId: string) =>
      (
        await api.request(
          `/admin/categories/${categoryId}/standings`,
          categoryStandingsSchema,
          { auth: true },
        )
      ).data,
    qualification: async (api: ApiClient, categoryId: string) =>
      (
        await api.request(
          `/admin/categories/${categoryId}/qualification`,
          qualificationResultSchema,
          { auth: true },
        )
      ).data,
    tieBreak: (api: ApiClient, groupId: string, body: RecordTieBreakRequest) =>
      api.request(`/admin/groups/${groupId}/tie-break`, z.unknown(), {
        method: "POST",
        body,
        headers: idempotentHeaders(),
        auth: true,
      }),
    bracket: async (api: ApiClient, categoryId: string) =>
      (
        await api.request(
          `/admin/categories/${categoryId}/bracket`,
          bracketViewSchema,
          { auth: true },
        )
      ).data,
  },
  courts: {
    list: (api: ApiClient, tournamentId: string) =>
      api.collection(`/admin/tournaments/${tournamentId}/courts`, courtSchema, {
        auth: true,
      }),
    create: async (
      api: ApiClient,
      tournamentId: string,
      body: CreateCourtRequest,
    ) =>
      (
        await api.request(
          `/admin/tournaments/${tournamentId}/courts`,
          courtSchema,
          { method: "POST", body, auth: true },
        )
      ).data,
    update: async (api: ApiClient, id: string, body: UpdateCourtRequest) =>
      (
        await api.request(`/admin/courts/${id}`, courtSchema, {
          method: "PATCH",
          body,
          auth: true,
        })
      ).data,
    remove: (api: ApiClient, id: string) =>
      api.request(`/admin/courts/${id}`, deletedSchema, {
        method: "DELETE",
        auth: true,
      }),
  },
  matches: {
    list: (api: ApiClient, query: ListMatchesQuery = {}) =>
      api.collection(
        `/admin/matches${queryString(query)}`,
        matchSummarySchema,
        { auth: true },
      ),
    get: async (api: ApiClient, id: string) =>
      (
        await api.request(`/admin/matches/${id}`, adminMatchDetailSchema, {
          auth: true,
        })
      ).data,
    scoresheet: async (api: ApiClient, id: string) =>
      (
        await api.request(`/admin/matches/${id}/scoresheet`, scoresheetSchema, {
          auth: true,
        })
      ).data,
    schedule: async (api: ApiClient, id: string, body: ScheduleMatchRequest) =>
      (
        await api.request(
          `/admin/matches/${id}/schedule`,
          adminMatchDetailSchema,
          { method: "PATCH", body, auth: true },
        )
      ).data,
    setLineup: async (api: ApiClient, id: string, body: SetRubberLineupRequest) =>
      (
        await api.request(`/admin/matches/${id}/lineup`, adminMatchDetailSchema, {
          method: "PUT",
          body,
          headers: idempotentHeaders(),
          auth: true,
        })
      ).data,
    assignScorer: async (
      api: ApiClient,
      id: string,
      body: AssignScorerRequest,
    ) =>
      (
        await api.request(
          `/admin/matches/${id}/assign-scorer`,
          adminMatchDetailSchema,
          { method: "POST", body, auth: true },
        )
      ).data,
    autoSchedule: (
      api: ApiClient,
      categoryId: string,
      body: AutoScheduleRequest,
    ) =>
      api.collection(
        `/admin/categories/${categoryId}/schedule/auto`,
        matchSummarySchema,
        { method: "POST", body, headers: idempotentHeaders(), auth: true },
      ),
    /** Puts right the result of a finished match; the server works out the winner. */
    correct: async (api: ApiClient, id: string, body: CorrectMatchRequest) =>
      (
        await api.request(`/admin/matches/${id}/correct`, adminMatchDetailSchema, {
          method: "POST",
          body,
          headers: idempotentHeaders(),
          auth: true,
        })
      ).data,
    /** "Kosongkan hasil": an imported match back to not played. */
    resetResult: async (api: ApiClient, id: string, reason: string) =>
      (
        await api.request(`/admin/matches/${id}/reset-result`, adminMatchDetailSchema, {
          method: "POST",
          body: { reason },
          headers: idempotentHeaders(),
          auth: true,
        })
      ).data,
    /** Every played match of an imported category back to not played. */
    resetCategoryResults: async (api: ApiClient, categoryId: string, reason: string) =>
      (
        await api.request(`/admin/categories/${categoryId}/reset-results`, resetResultsResponseSchema, {
          method: "POST",
          body: { reason },
          headers: idempotentHeaders(),
          auth: true,
        })
      ).data,
    /** "Hapus partai": an imported match that has not started. */
    remove: async (api: ApiClient, id: string, reason: string) =>
      (
        await api.request(`/admin/matches/${id}/remove`, removeMatchesResponseSchema, {
          method: "POST",
          body: { reason },
          headers: idempotentHeaders(),
          auth: true,
        })
      ).data,
    /** Every unstarted imported match of a category. */
    removeUnplayed: async (api: ApiClient, categoryId: string, reason: string) =>
      (
        await api.request(`/admin/categories/${categoryId}/remove-unplayed`, removeMatchesResponseSchema, {
          method: "POST",
          body: { reason },
          headers: idempotentHeaders(),
          auth: true,
        })
      ).data,
    /** Plans several categories at once; `save: false` only previews. */
    autoScheduleTournament: async (
      api: ApiClient,
      tournamentId: string,
      body: AutoScheduleTournamentRequest,
      save: boolean,
    ) =>
      (
        await api.request(
          `/admin/tournaments/${tournamentId}/schedule/auto${save ? "" : "/preview"}`,
          autoSchedulePlanSchema,
          {
            method: "POST",
            body,
            ...(save ? { headers: idempotentHeaders() } : {}),
            auth: true,
          },
        )
      ).data,
  },
  /** An order of play exported from Tournament Planner (PBSI): preview, then import. */
  scheduleImport: {
    preview: async (api: ApiClient, tournamentId: string, body: ScheduleImportRequest) =>
      (
        await api.request(
          `/admin/tournaments/${tournamentId}/schedule-import/preview`,
          scheduleImportPlanSchema,
          { method: "POST", body, auth: true },
        )
      ).data,
    commit: async (api: ApiClient, tournamentId: string, body: ScheduleImportRequest) =>
      (
        await api.request(
          `/admin/tournaments/${tournamentId}/schedule-import`,
          scheduleImportPlanSchema,
          { method: "POST", body, headers: idempotentHeaders(), auth: true },
        )
      ).data,
  },
  /** A draw's participants (PBSI's per-event sheets): preview, then import. */
  participantImport: {
    preview: async (api: ApiClient, tournamentId: string, body: ParticipantImportRequest) =>
      (
        await api.request(
          `/admin/tournaments/${tournamentId}/participant-import/preview`,
          participantImportPlanSchema,
          { method: "POST", body, auth: true, timeoutMs: IMPORT_TIMEOUT_MS },
        )
      ).data,
    commit: async (api: ApiClient, tournamentId: string, body: ParticipantImportRequest) =>
      (
        await api.request(
          `/admin/tournaments/${tournamentId}/participant-import`,
          participantImportPlanSchema,
          { method: "POST", body, headers: idempotentHeaders(), auth: true, timeoutMs: IMPORT_TIMEOUT_MS },
        )
      ).data,
  },
  /** Logos on the court monitors' waiting screen; each change answers with the new list. */
  logos: {
    list: async (api: ApiClient, tournamentId: string) =>
      (await api.collection(`/admin/tournaments/${tournamentId}/logos`, tournamentLogoSchema, { auth: true })).data,
    upload: async (api: ApiClient, tournamentId: string, body: UploadTournamentLogoRequest) =>
      (await api.collection(`/admin/tournaments/${tournamentId}/logos`, tournamentLogoSchema, { method: "POST", body, auth: true })).data,
    order: async (api: ApiClient, tournamentId: string, ids: string[]) =>
      (await api.collection(`/admin/tournaments/${tournamentId}/logos/order`, tournamentLogoSchema, { method: "PUT", body: { ids }, auth: true })).data,
    remove: async (api: ApiClient, tournamentId: string, logoId: string) =>
      (await api.collection(`/admin/tournaments/${tournamentId}/logos/${logoId}`, tournamentLogoSchema, { method: "DELETE", auth: true })).data,
  },
  /** The emergency switch for public live scores. */
  publicLive: {
    get: async (api: ApiClient, tournamentId: string) =>
      (await api.request(`/admin/tournaments/${tournamentId}/public-live`, publicLiveStateSchema, { auth: true })).data,
    update: async (api: ApiClient, tournamentId: string, body: UpdatePublicLiveRequest) =>
      (
        await api.request(`/admin/tournaments/${tournamentId}/public-live`, publicLiveStateSchema, {
          method: "PUT",
          body,
          auth: true,
        })
      ).data,
  },
  /** The match desk: calls waiting matches to courts. */
  callDesk: {
    get: async (api: ApiClient, tournamentId: string) =>
      (
        await api.request(
          `/admin/tournaments/${tournamentId}/call-desk`,
          callDeskSchema,
          { auth: true },
        )
      ).data,
    call: async (api: ApiClient, matchId: string, courtId: string) =>
      (
        await api.request(`/admin/matches/${matchId}/call`, matchSummarySchema, {
          method: "POST",
          body: { courtId },
          auth: true,
        })
      ).data,
    queue: async (api: ApiClient, matchId: string, courtId: string) =>
      (
        await api.request(`/admin/matches/${matchId}/queue`, matchSummarySchema, {
          method: "POST",
          body: { courtId },
          auth: true,
        })
      ).data,
    unqueue: async (api: ApiClient, matchId: string) =>
      (
        await api.request(`/admin/matches/${matchId}/unqueue`, matchSummarySchema, {
          method: "POST",
          body: {},
          auth: true,
        })
      ).data,
    uncall: async (api: ApiClient, matchId: string) =>
      (
        await api.request(`/admin/matches/${matchId}/uncall`, matchSummarySchema, {
          method: "POST",
          body: {},
          auth: true,
        })
      ).data,
    /** The tournament referee went to a court that called: its call is cleared. */
    resolveRefereeCall: async (api: ApiClient, courtId: string) =>
      (
        await api.request(`/admin/courts/${courtId}/referee-call/resolve`, refereeCallStateSchema, {
          method: "POST",
          body: {},
          auth: true,
        })
      ).data,
    /** A side that never came to court: the desk records the walkover, before play starts. */
    walkover: async (api: ApiClient, matchId: string, walkoverAgainstTeamId: string, expectedRevision: number) =>
      (
        await api.request(`/admin/matches/${matchId}/walkover`, adminMatchDetailSchema, {
          method: "POST",
          body: { walkoverAgainstTeamId, expectedRevision },
          headers: idempotentHeaders(),
          auth: true,
        })
      ).data,
  },
  /** Shuttles: rules, the recap, the desk's validation and payments. */
  shuttles: {
    report: async (api: ApiClient, tournamentId: string) =>
      (await api.request(`/admin/tournaments/${tournamentId}/shuttles`, shuttleReportSchema, { auth: true })).data,
    updateRules: async (api: ApiClient, tournamentId: string, rules: ShuttleRules | null) =>
      (
        await api.request(`/admin/tournaments/${tournamentId}/shuttles/rules`, z.unknown(), {
          method: "PUT",
          body: { rules },
          auth: true,
        })
      ).data,
    updateCategory: async (api: ApiClient, categoryId: string, override: ShuttleOverride | null) =>
      (
        await api.request(`/admin/categories/${categoryId}/shuttles/rules`, z.unknown(), {
          method: "PUT",
          body: { override },
          auth: true,
        })
      ).data,
    verify: async (api: ApiClient, matchId: string, count: number) =>
      (
        await api.request(`/admin/matches/${matchId}/shuttles`, z.unknown(), {
          method: "PUT",
          body: { count },
          auth: true,
        })
      ).data,
    pay: async (api: ApiClient, tournamentId: string, body: { teamId: string; amount: number; note?: string }) =>
      (
        await api.request(`/admin/tournaments/${tournamentId}/shuttles/payments`, shuttlePaymentSchema, {
          method: "POST",
          body,
          headers: idempotentHeaders(),
          auth: true,
        })
      ).data,
    reset: async (api: ApiClient, tournamentId: string, reason: string) =>
      (
        await api.request(`/admin/tournaments/${tournamentId}/shuttles/reset`, z.object({ matches: z.number(), paymentsDeleted: z.number() }), {
          method: "POST",
          body: { reason },
          auth: true,
        })
      ).data,
    deletePayment: async (api: ApiClient, tournamentId: string, paymentId: string) =>
      (
        await api.request(`/admin/tournaments/${tournamentId}/shuttles/payments/${paymentId}`, z.unknown(), {
          method: "DELETE",
          auth: true,
        })
      ).data,
  },
  /** TMS registration app: its unsynced events plus this community's imports. */
  tms: {
    events: (api: ApiClient, communityId: string) =>
      api.collection(
        `/admin/integrations/tms/events${queryString({ communityId })}`,
        tmsEventSummarySchema,
        { auth: true },
      ),
    preview: async (api: ApiClient, eventId: number, communityId: string) =>
      (
        await api.request(
          `/admin/integrations/tms/events/${eventId}/preview`,
          tmsSyncPlanSchema,
          { method: "POST", body: { communityId }, auth: true },
        )
      ).data,
    sync: async (api: ApiClient, eventId: number, communityId: string) =>
      (
        await api.request(
          `/admin/integrations/tms/events/${eventId}/sync`,
          tmsSyncPlanSchema,
          {
            method: "POST",
            body: { communityId },
            headers: idempotentHeaders(),
            auth: true,
          },
        )
      ).data,
  },
} as const;

export type AdminApi = typeof adminApi;
void teamSchema;
