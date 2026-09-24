import { API_ORIGIN } from './fixtures.js';

/**
 * A minimal, framework-independent HTTP client used only to look up server-assigned
 * identifiers (team ids, match ids) that the admin UI does not currently expose as
 * links or data attributes. Every state-changing action in the specs still goes
 * through the real browser UI; this only ever issues read requests (plus the login
 * call needed to authorize them) against the same real API the browser talks to.
 */

interface Envelope<T> {
  readonly data: T;
}

export async function apiLogin(email: string, password: string): Promise<string> {
  const response = await fetch(`${API_ORIGIN}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (!response.ok) throw new Error(`Login failed for ${email}: ${response.status} ${await response.text()}`);
  const body = (await response.json()) as Envelope<{ accessToken: string }>;
  return body.data.accessToken;
}

export async function apiGet<T>(path: string, token: string): Promise<T> {
  const response = await fetch(`${API_ORIGIN}${path}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (!response.ok) throw new Error(`GET ${path} failed: ${response.status} ${await response.text()}`);
  const body = (await response.json()) as Envelope<T>;
  return body.data;
}

export interface AdminTeamRef {
  readonly id: string;
  readonly displayName: string;
}

export interface AdminMatchRef {
  readonly id: string;
  readonly stageId: string | null;
  readonly groupId: string | null;
  readonly homeTeamId: string | null;
  readonly awayTeamId: string | null;
  readonly status: string;
}

export async function teamsByName(token: string, categoryId: string): Promise<Map<string, string>> {
  const teams = await apiGet<AdminTeamRef[]>(`/api/v1/admin/categories/${categoryId}/teams`, token);
  return new Map(teams.map((team) => [team.displayName, team.id]));
}

export async function matchesForCategory(token: string, categoryId: string): Promise<AdminMatchRef[]> {
  return apiGet<AdminMatchRef[]>(`/api/v1/admin/matches?categoryId=${categoryId}`, token);
}

export interface AdminStageRef {
  readonly id: string;
  readonly type: string;
}

export async function stagesForCategory(token: string, categoryId: string): Promise<AdminStageRef[]> {
  return apiGet<AdminStageRef[]>(`/api/v1/admin/categories/${categoryId}/stages`, token);
}
