import {
  refereeCallStateSchema,
  tournamentLogoRefSchema,
  tournamentLogoSchema,
  type MatchIncident,
  type RefereeCallReason,
  savedRalliesSchema,
  scorerMatchSchema,
  scorerMatchSummarySchema,
  scorerShuttlesSchema,
  scorerTournamentCourtsSchema,
  type Rally,
  type RelayCommandRequest,
  type ScorerMatch,
  type ServiceState,
} from '@tournament/contracts';

import type { ApiClient } from './client';

const DEVICE_KEY = 'scorer-device-id';
const COURT_KEY = 'scorer-court';

let memoryDeviceId: string | null = null;

/**
 * This phone's own id. Every court phone signs in with the same community account,
 * so the server tells phones apart by this id when it locks a live match to one phone.
 */
export function scorerDeviceId(): string {
  try {
    const stored = window.localStorage.getItem(DEVICE_KEY);
    if (stored) return stored;
    const created = crypto.randomUUID();
    window.localStorage.setItem(DEVICE_KEY, created);
    return created;
  } catch {
    memoryDeviceId ??= crypto.randomUUID();
    return memoryDeviceId;
  }
}

export interface ScorerCourtChoice {
  readonly tournamentId: string;
  readonly courtId: string;
}

/** The court this phone was set up for, remembered between visits. */
export function savedScorerCourt(): ScorerCourtChoice | null {
  try {
    const raw = window.localStorage.getItem(COURT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ScorerCourtChoice>;
    return typeof parsed.tournamentId === 'string' && typeof parsed.courtId === 'string'
      ? { tournamentId: parsed.tournamentId, courtId: parsed.courtId }
      : null;
  } catch {
    return null;
  }
}

export function saveScorerCourt(choice: ScorerCourtChoice | null): void {
  try {
    if (choice === null) window.localStorage.removeItem(COURT_KEY);
    else window.localStorage.setItem(COURT_KEY, JSON.stringify(choice));
  } catch {
    // Remembering the court is a convenience; the phone can pick it again.
  }
}

const deviceHeaders = () => ({ 'X-Scorer-Device': scorerDeviceId() });

async function mutation(api: ApiClient, path: string, body: object): Promise<ScorerMatch> {
  return (await api.request(path, scorerMatchSchema, { method: 'POST', body, auth: true, headers: deviceHeaders() })).data;
}

const revision = (expectedRevision: number) => ({ expectedRevision });
const matchPath = (id: string) => `/scorer/matches/${encodeURIComponent(id)}`;

export const scorerApi = {
  courts: (api: ApiClient) => api.collection('/scorer/courts', scorerTournamentCourtsSchema, { auth: true }),
  /** Logos for a monitor's waiting screen: which ones, then each picture by its id. */
  logos: (api: ApiClient, tournamentId: string) => api.collection(`/scorer/tournaments/${encodeURIComponent(tournamentId)}/logos`, tournamentLogoRefSchema, { auth: true }),
  logo: async (api: ApiClient, tournamentId: string, id: string) => (await api.request(`/scorer/tournaments/${encodeURIComponent(tournamentId)}/logos/${encodeURIComponent(id)}`, tournamentLogoSchema, { auth: true })).data,
  queue: (api: ApiClient, tournamentId: string, courtId: string) => api.collection(
    `/scorer/tournaments/${encodeURIComponent(tournamentId)}/courts/${encodeURIComponent(courtId)}/queue`,
    scorerMatchSummarySchema,
    { auth: true },
  ),
  get: async (api: ApiClient, id: string) => (await api.request(matchPath(id), scorerMatchSchema, { auth: true })).data,
  claim: (api: ApiClient, id: string) => mutation(api, `${matchPath(id)}/claim`, {}),
  relay: (api: ApiClient, id: string, body: RelayCommandRequest) => mutation(api, `${matchPath(id)}/relay`, body),
  start: (api: ApiClient, id: string, expectedRevision: number) => mutation(api, `${matchPath(id)}/start`, revision(expectedRevision)),
  /**
   * The phone's live score for a set; safe to repeat. `previous` is the score this phone
   * last synced, so an organiser's correction made meanwhile is refused, not overwritten.
   */
  syncScore: async (api: ApiClient, id: string, setNumber: number, score: { home: number; away: number; serviceState?: ServiceState | null }, previous: { home: number; away: number }) => (
    await api.request(`${matchPath(id)}/sets/${setNumber}/score`, scorerMatchSchema, {
      method: 'PUT',
      body: { homeScore: score.home, awayScore: score.away, previousHomeScore: previous.home, previousAwayScore: previous.away, serviceState: score.serviceState },
      auth: true,
      headers: deviceHeaders(),
    })
  ).data,
  /** A finished game's rallies, for the printed scoresheet. Its own route and request limit. */
  saveRallies: async (api: ApiClient, id: string, setNumber: number, rallies: readonly Rally[]) => {
    await api.request(`/rally-logs/matches/${encodeURIComponent(id)}/sets/${setNumber}`, savedRalliesSchema, { method: 'PUT', body: { rallies }, auth: true });
  },
  setService: async (api: ApiClient, id: string, setNumber: number, serviceState: ServiceState, previous: { home: number; away: number }) => (
    await api.request(`${matchPath(id)}/sets/${setNumber}/service`, scorerMatchSchema, {
      method: 'PUT',
      body: { serviceState, previousHomeScore: previous.home, previousAwayScore: previous.away },
      auth: true,
      headers: deviceHeaders(),
    })
  ).data,
  /** Shuttles used in the match, sent as a total. */
  shuttles: async (api: ApiClient, id: string) => (await api.request(`${matchPath(id)}/shuttles`, scorerShuttlesSchema, { auth: true })).data,
  setShuttles: async (api: ApiClient, id: string, count: number) => (
    await api.request(`${matchPath(id)}/shuttles`, scorerShuttlesSchema, { method: 'PUT', body: { count }, auth: true, headers: deviceHeaders() })
  ).data,
  /** Queue replays: name the set, send no revision; a repeat is recognised by the server. */
  startSetNumbered: (api: ApiClient, id: string, setNumber: number) => mutation(api, `${matchPath(id)}/sets`, { setNumber }),
  completeSetReplayable: (api: ApiClient, id: string, setNumber: number) => mutation(api, `${matchPath(id)}/sets/${setNumber}/complete`, {}),
  completeReplayable: (api: ApiClient, id: string) => mutation(api, `${matchPath(id)}/complete`, {}),
  startSet: (api: ApiClient, id: string, expectedRevision: number) => mutation(api, `${matchPath(id)}/sets`, revision(expectedRevision)),
  point: (api: ApiClient, id: string, setNumber: number, team: 'HOME' | 'AWAY', expectedRevision: number) => mutation(api, `${matchPath(id)}/sets/${setNumber}/point`, { team, expectedRevision }),
  updateScore: async (api: ApiClient, id: string, setNumber: number, homeScore: number, awayScore: number, expectedRevision: number) => (
    await api.request(`${matchPath(id)}/sets/${setNumber}`, scorerMatchSchema, { method: 'PATCH', body: { homeScore, awayScore, expectedRevision }, auth: true, headers: deviceHeaders() })
  ).data,
  undo: (api: ApiClient, id: string, setNumber: number, expectedRevision: number) => mutation(api, `${matchPath(id)}/sets/${setNumber}/undo`, revision(expectedRevision)),
  completeSet: (api: ApiClient, id: string, setNumber: number, expectedRevision: number) => mutation(api, `${matchPath(id)}/sets/${setNumber}/complete`, revision(expectedRevision)),
  complete: (api: ApiClient, id: string, expectedRevision: number) => mutation(api, `${matchPath(id)}/complete`, revision(expectedRevision)),
  walkover: (api: ApiClient, id: string, walkoverAgainstTeamId: string, expectedRevision: number) => mutation(api, `${matchPath(id)}/walkover`, { walkoverAgainstTeamId, expectedRevision }),
  retire: (api: ApiClient, id: string, retiredTeamId: string, expectedRevision: number) => mutation(api, `${matchPath(id)}/retire`, { retiredTeamId, expectedRevision }),
  /** Cards, injuries and stoppages. The id is this phone's, so a resend is harmless. */
  recordIncident: (api: ApiClient, id: string, incident: MatchIncident) => mutation(api, `${matchPath(id)}/incidents`, incident),
  removeIncident: async (api: ApiClient, id: string, incidentId: string) => (
    await api.request(`${matchPath(id)}/incidents/${encodeURIComponent(incidentId)}`, scorerMatchSchema, { method: 'DELETE', auth: true, headers: deviceHeaders() })
  ).data,
  /** A black card: the match ends for the other side. */
  disqualify: (api: ApiClient, id: string, incident: Omit<MatchIncident, 'kind'>) => mutation(api, `${matchPath(id)}/disqualify`, { incident }),
  /** "Panggil referee": the court's open call, or null once the desk handled it. */
  refereeCall: async (api: ApiClient, id: string) =>
    (await api.request(`${matchPath(id)}/referee-call`, refereeCallStateSchema, { auth: true })).data.refereeCall,
  callReferee: async (api: ApiClient, id: string, reason: RefereeCallReason) =>
    (await api.request(`${matchPath(id)}/referee-call`, refereeCallStateSchema, { method: 'POST', body: { reason }, auth: true })).data.refereeCall,
  cancelRefereeCall: async (api: ApiClient, id: string) =>
    (await api.request(`${matchPath(id)}/referee-call`, refereeCallStateSchema, { method: 'DELETE', auth: true })).data.refereeCall,
} as const;
