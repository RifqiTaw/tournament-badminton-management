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

/**
 * Setup-only writes: a spec that is about one screen's behaviour seeds everything
 * upstream of it through the real API (the same endpoints the UI calls), so the
 * browser time goes to the screens under test.
 */
export async function apiSend<T>(method: 'POST' | 'PUT' | 'PATCH', path: string, token: string | null, body: unknown): Promise<T> {
  const response = await fetch(`${API_ORIGIN}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      'idempotency-key': crypto.randomUUID(),
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${method} ${path} failed: ${response.status} ${await response.text()}`);
  const parsed = (await response.json()) as Envelope<T>;
  return parsed.data;
}

/**
 * What is left of the public API's per-minute request budget, read from its own rate-limit
 * header. Every public page render (and so every realtime refresh of one) draws on the same
 * budget, so this is how a spec measures how hard a screen leans on it. The probe itself costs
 * one request.
 */
export async function publicBudgetRemaining(): Promise<number> {
  const response = await fetch(`${API_ORIGIN}/api/v1/public/tournaments`);
  return Number(response.headers.get('ratelimit-remaining'));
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
