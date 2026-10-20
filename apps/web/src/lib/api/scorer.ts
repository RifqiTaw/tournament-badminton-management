import {
  scorerMatchSchema,
  scorerMatchSummarySchema,
  type ScorerMatch,
} from '@tournament/contracts';

import type { ApiClient } from './client';

const revision = (expectedRevision: number) => ({ expectedRevision });

async function mutation(api: ApiClient, path: string, body: object): Promise<ScorerMatch> {
  return (await api.request(path, scorerMatchSchema, { method: 'POST', body, auth: true })).data;
}

export const scorerApi = {
  relay: (api: ApiClient, id: string, body: import('@tournament/contracts').RelayCommandRequest) => mutation(api, `/scorer/matches/${encodeURIComponent(id)}/relay`, body),
  assigned: (api: ApiClient, status?: string) => api.collection(
    `/scorer/matches/assigned${status ? `?status=${encodeURIComponent(status)}` : ''}`,
    scorerMatchSummarySchema,
    { auth: true },
  ),
  get: async (api: ApiClient, id: string) => (await api.request(`/scorer/matches/${encodeURIComponent(id)}`, scorerMatchSchema, { auth: true })).data,
  start: (api: ApiClient, id: string, expectedRevision: number) => mutation(api, `/scorer/matches/${encodeURIComponent(id)}/start`, revision(expectedRevision)),
  startSet: (api: ApiClient, id: string, expectedRevision: number) => mutation(api, `/scorer/matches/${encodeURIComponent(id)}/sets`, revision(expectedRevision)),
  point: (api: ApiClient, id: string, setNumber: number, team: 'HOME' | 'AWAY', expectedRevision: number) => mutation(api, `/scorer/matches/${encodeURIComponent(id)}/sets/${setNumber}/point`, { team, expectedRevision }),
  updateScore: async (api: ApiClient, id: string, setNumber: number, homeScore: number, awayScore: number, expectedRevision: number) => (
    await api.request(`/scorer/matches/${encodeURIComponent(id)}/sets/${setNumber}`, scorerMatchSchema, { method: 'PATCH', body: { homeScore, awayScore, expectedRevision }, auth: true })
  ).data,
  undo: (api: ApiClient, id: string, setNumber: number, expectedRevision: number) => mutation(api, `/scorer/matches/${encodeURIComponent(id)}/sets/${setNumber}/undo`, revision(expectedRevision)),
  completeSet: (api: ApiClient, id: string, setNumber: number, expectedRevision: number) => mutation(api, `/scorer/matches/${encodeURIComponent(id)}/sets/${setNumber}/complete`, revision(expectedRevision)),
  complete: (api: ApiClient, id: string, expectedRevision: number) => mutation(api, `/scorer/matches/${encodeURIComponent(id)}/complete`, revision(expectedRevision)),
  walkover: (api: ApiClient, id: string, walkoverAgainstTeamId: string, expectedRevision: number) => mutation(api, `/scorer/matches/${encodeURIComponent(id)}/walkover`, { walkoverAgainstTeamId, expectedRevision }),
  retire: (api: ApiClient, id: string, retiredTeamId: string, expectedRevision: number) => mutation(api, `/scorer/matches/${encodeURIComponent(id)}/retire`, { retiredTeamId, expectedRevision }),
} as const;
