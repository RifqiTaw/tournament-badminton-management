/**
 * Shared constants between global-setup.ts (seeds the database) and the spec files
 * (log in as these users). Kept in one place so the two never drift apart.
 */

export const API_PORT = 3100;
export const WEB_PORT = 3101;
export const API_ORIGIN = `http://localhost:${API_PORT}`;
export const WEB_ORIGIN = `http://localhost:${WEB_PORT}`;

export const JWT_SECRET = 'e2e-test-secret-that-is-longer-than-thirty-two-characters';

export const ADMIN_USER = {
  email: 'e2e-admin@example.test',
  password: 'e2e admin correct horse battery',
  fullName: 'E2E Admin',
} as const;

export const SCORER_USER = {
  email: 'e2e-scorer@example.test',
  password: 'e2e scorer correct horse battery',
  fullName: 'E2E Scorer',
} as const;

/**
 * Resolves the dedicated E2E database URL from the same DATABASE_URL convention the
 * rest of the workspace uses, swapping in a database name that neither the dev
 * database nor the Vitest integration `tournament_test` database ever touches, so the
 * three can never clobber each other's state.
 */
export function e2eDatabaseUrl(): string {
  if (process.env.E2E_DATABASE_URL !== undefined && process.env.E2E_DATABASE_URL.trim() !== '') {
    return process.env.E2E_DATABASE_URL;
  }
  const base = new URL(process.env.DATABASE_URL ?? 'postgresql://tournament:tournament@localhost:5434/tournament');
  base.pathname = '/tournament_e2e';
  return base.toString();
}

/** The maintenance connection used only to `CREATE DATABASE tournament_e2e` if missing. */
export function e2eMaintenanceDatabaseUrl(): string {
  const url = new URL(e2eDatabaseUrl());
  url.pathname = '/postgres';
  return url.toString();
}
