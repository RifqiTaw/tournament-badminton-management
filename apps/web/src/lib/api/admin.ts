import {
  adminCategoryDetailSchema,
  adminMatchDetailSchema,
  adminStageSchema,
  adminTeamSchema,
  adminTournamentDetailSchema,
  bracketPreviewSchema,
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
  scheduleBoardSchema,
  scheduleLockSchema,
  scheduleRunApplyResultSchema,
  scheduleRunPreviewSchema,
  scheduleRunSchema,
  scheduleRunSummarySchema,
  scheduleRunValidationSchema,
  schedulingSettingsSchema,
  stageSchema,
  teamSchema,
  tournamentConfigurationSchema,
  tournamentSummarySchema,
  tmsEventSummarySchema,
  tmsSyncPlanSchema,
  withdrawalPlanSchema,
  type AddPlayerAffiliationInput,
  type AssignScorerRequest,
  type AutoScheduleRequest,
  type CancelTournamentRequest,
  type CreateCategoryRequest,
  type CreateClubRequest,
  type CreateCourtRequest,
  type CreateCourtUnavailabilityRequest,
  type CreateTournamentSessionRequest,
  type GenerateScheduleRunRequest,
  type CreatePlayerInput,
  type CreateRegistrationRequest,
  type CreateStagePlanRequest,
  type CreateTeamRosterRequest,
  type CreateTournamentRequest,
  type ExecuteDrawRequest,
  type GenerateBracketRequest,
  type ListMatchesQuery,
  type ListRegistrationsQuery,
  type RecordTieBreakRequest,
  type ReplaceTeamRosterRequest,
  type ScheduleMatchRequest,
  type SetRubberLineupRequest,
  type SearchClubsInput,
  type SearchPlayerDirectoryInput,
  type TournamentConfiguration,
  type UpdateCategoryRequest,
  type UpdateCourtRequest,
  type UpdateSchedulingSettingsRequest,
  type UpdateTournamentSessionRequest,
  type UpdatePlayerRequest,
  type UpdateTeamRequest,
  type UpdateTournamentRequest,
  type UpsertCommunityPlayerProfileRequest,
} from "@tournament/contracts";
import { z } from "zod";

import type { ApiClient } from "./client";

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

/** Body of the scheduling mutations that only carry the optional revision guard. */
function guard(expectedScheduleRevision: number | undefined): { expectedScheduleRevision?: number } {
  return expectedScheduleRevision === undefined ? {} : { expectedScheduleRevision };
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
    ) =>
      (
        await api.request(
          `/admin/teams/${id}/${disqualify ? "disqualify" : "withdraw"}`,
          withdrawalPlanSchema,
          {
            method: "POST",
            body: { reason },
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
  },
  /** Scheduling planner (Phases S2–S5). Mutations may carry `expectedScheduleRevision`. */
  scheduling: {
    board: async (api: ApiClient, tournamentId: string) =>
      (await api.request(`/admin/tournaments/${tournamentId}/schedule-board`, scheduleBoardSchema, { auth: true })).data,
    settings: async (api: ApiClient, tournamentId: string) =>
      (await api.request(`/admin/tournaments/${tournamentId}/scheduling`, schedulingSettingsSchema, { auth: true })).data,
    updateSettings: async (api: ApiClient, tournamentId: string, body: UpdateSchedulingSettingsRequest) =>
      (await api.request(`/admin/tournaments/${tournamentId}/scheduling`, schedulingSettingsSchema, { method: "PATCH", body, auth: true })).data,
    createSession: async (api: ApiClient, tournamentId: string, body: CreateTournamentSessionRequest) =>
      (await api.request(`/admin/tournaments/${tournamentId}/sessions`, schedulingSettingsSchema, { method: "POST", body, headers: idempotentHeaders(), auth: true })).data,
    updateSession: async (api: ApiClient, id: string, body: UpdateTournamentSessionRequest) =>
      (await api.request(`/admin/sessions/${id}`, schedulingSettingsSchema, { method: "PATCH", body, auth: true })).data,
    deleteSession: async (api: ApiClient, id: string, expectedScheduleRevision?: number) =>
      (await api.request(`/admin/sessions/${id}`, schedulingSettingsSchema, { method: "DELETE", body: guard(expectedScheduleRevision), auth: true })).data,
    createClosure: async (api: ApiClient, courtId: string, body: CreateCourtUnavailabilityRequest) =>
      (await api.request(`/admin/courts/${courtId}/unavailability`, schedulingSettingsSchema, { method: "POST", body, headers: idempotentHeaders(), auth: true })).data,
    deleteClosure: async (api: ApiClient, id: string, expectedScheduleRevision?: number) =>
      (await api.request(`/admin/court-unavailability/${id}`, schedulingSettingsSchema, { method: "DELETE", body: guard(expectedScheduleRevision), auth: true })).data,
    lock: async (api: ApiClient, matchId: string, expectedScheduleRevision?: number) =>
      (await api.request(`/admin/matches/${matchId}/schedule-lock`, scheduleLockSchema, { method: "POST", body: guard(expectedScheduleRevision), auth: true })).data,
    unlock: async (api: ApiClient, matchId: string, expectedScheduleRevision?: number) =>
      (await api.request(`/admin/matches/${matchId}/schedule-lock`, scheduleLockSchema, { method: "DELETE", body: guard(expectedScheduleRevision), auth: true })).data,
    generate: async (api: ApiClient, tournamentId: string, body: GenerateScheduleRunRequest) =>
      (await api.request(`/admin/tournaments/${tournamentId}/schedule-runs`, scheduleRunSchema, { method: "POST", body, headers: idempotentHeaders(), auth: true })).data,
    runs: (api: ApiClient, tournamentId: string) =>
      api.collection(`/admin/tournaments/${tournamentId}/schedule-runs`, scheduleRunSummarySchema, { auth: true }),
    preview: async (api: ApiClient, runId: string) =>
      (await api.request(`/admin/schedule-runs/${runId}/preview`, scheduleRunPreviewSchema, { auth: true })).data,
    validate: async (api: ApiClient, runId: string) =>
      (await api.request(`/admin/schedule-runs/${runId}/validate`, scheduleRunValidationSchema, { method: "POST", body: {}, auth: true })).data,
    apply: async (api: ApiClient, runId: string, body: { expectedScheduleRevision: number; acknowledgeWarnings?: boolean }) =>
      (await api.request(`/admin/schedule-runs/${runId}/apply`, scheduleRunApplyResultSchema, { method: "POST", body, headers: idempotentHeaders(), auth: true })).data,
    discard: async (api: ApiClient, runId: string) =>
      (await api.request(`/admin/schedule-runs/${runId}/discard`, scheduleRunSummarySchema, { method: "POST", body: {}, headers: idempotentHeaders(), auth: true })).data,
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
