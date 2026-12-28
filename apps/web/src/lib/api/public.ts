import {
  bracketViewSchema,
  categoryDetailSchema,
  categoryStandingsSchema,
  groupSchema,
  matchDetailSchema,
  matchSummarySchema,
  stageSchema,
  teamSchema,
  tournamentDetailSchema,
  tournamentSummarySchema,
} from '@tournament/contracts';

import type { ApiClient } from './client';
import { apiEndpoints } from './endpoints';

export async function listPublicTournaments(client: ApiClient) {
  return client.collection(apiEndpoints.public.tournaments, tournamentSummarySchema, {
    method: 'GET',
  });
}

export async function getPublicTournament(client: ApiClient, slug: string) {
  return client.request(apiEndpoints.public.tournament(slug), tournamentDetailSchema, {
    method: 'GET',
  });
}

export const publicApi = {
  tournaments: listPublicTournaments,
  tournament: async (client: ApiClient, slug: string) => (await getPublicTournament(client, slug)).data,
  categories: (client: ApiClient, slug: string) => client.collection(apiEndpoints.public.categories(slug), categoryDetailSchema),
  schedule: (client: ApiClient, slug: string) => client.collection(apiEndpoints.public.schedule(slug), matchSummarySchema),
  category: async (client: ApiClient, id: string) => (await client.request(apiEndpoints.public.category(id), categoryDetailSchema)).data,
  /** The teams of every category at once, for a page about the whole tournament. */
  tournamentTeams: (client: ApiClient, slug: string) => client.collection(apiEndpoints.public.tournamentTeams(slug), teamSchema),
  teams: (client: ApiClient, id: string) => client.collection(apiEndpoints.public.categoryTeams(id), teamSchema),
  stages: (client: ApiClient, id: string) => client.collection(apiEndpoints.public.categoryStages(id), stageSchema),
  groups: (client: ApiClient, id: string) => client.collection(apiEndpoints.public.categoryGroups(id), groupSchema),
  standings: async (client: ApiClient, id: string) => (await client.request(apiEndpoints.public.categoryStandings(id), categoryStandingsSchema)).data,
  matches: (client: ApiClient, id: string) => client.collection(apiEndpoints.public.categoryMatches(id), matchSummarySchema),
  bracket: async (client: ApiClient, id: string) => (await client.request(apiEndpoints.public.categoryBracket(id), bracketViewSchema)).data,
  match: async (client: ApiClient, id: string) => (await client.request(apiEndpoints.public.match(id), matchDetailSchema)).data,
  /**
   * What a viewer following live scores polls: every live match of the tournament, or one
   * match (`?live=1`, so the organisers' emergency switch applies). `pollSeconds` is set
   * when the organisers slowed viewers down.
   */
  followLive: async (client: ApiClient, slug: string) => {
    const page = await client.collection(apiEndpoints.public.live(slug), matchDetailSchema);
    return { matches: page.data, pollSeconds: page.meta.livePollSeconds ?? null };
  },
  followMatch: async (client: ApiClient, id: string, revision?: number) => {
    // After a change announced by a realtime event, `rev` makes the address new, so a copy
    // a CDN kept from just before the change cannot be served.
    const query = revision === undefined ? '?live=1' : `?live=1&rev=${revision}`;
    const answer = await client.request(`${apiEndpoints.public.match(id)}${query}`, matchDetailSchema);
    return { match: answer.data, pollSeconds: answer.meta.livePollSeconds ?? null };
  },
  /** Every match of the tournament being played now, in one request. */
  live: async (client: ApiClient, slug: string) => (await client.collection(apiEndpoints.public.live(slug), matchDetailSchema)).data,
  /** A TEAM NORMAL tie's rubbers, each with its games and lineup. */
  rubbers: async (client: ApiClient, categoryId: string, tieId: string) => {
    const page = await client.collection(`${apiEndpoints.public.categoryMatches(categoryId)}?parentMatchId=${encodeURIComponent(tieId)}`, matchSummarySchema);
    return Promise.all(page.data.map(async (rubber) => (await client.request(apiEndpoints.public.match(rubber.id), matchDetailSchema)).data));
  },
} as const;
