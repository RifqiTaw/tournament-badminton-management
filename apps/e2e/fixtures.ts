import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as loadDotenv } from 'dotenv';

/**
 * Shared constants between global-setup.ts (prepares the database) and the spec files.
 * There is no more seeded role-based account (MC-11 removed the last one, ADMIN/SCORER):
 * every identity in the suite registers itself through the real `/register` endpoint,
 * exactly like a real signup, so all this hands out is a fresh, never-reused identity.
 */

// Previously loaded only as an incidental side effect of importing `@tournament/database`
// (its `config.ts` loads the repo-root `.env` on import); this package's own
// `global-setup.ts` no longer imports that package, so without this, `DATABASE_URL`
// below silently falls back to a hardcoded default that does not point at this
// project's Postgres container.
loadDotenv({ path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../.env') });

export const API_PORT = 3100;
export const WEB_PORT = 3101;
export const API_ORIGIN = `http://localhost:${API_PORT}`;
export const WEB_ORIGIN = `http://localhost:${WEB_PORT}`;

export const JWT_SECRET = 'e2e-test-secret-that-is-longer-than-thirty-two-characters';

export interface TestUser {
  readonly email: string;
  readonly password: string;
  readonly fullName: string;
}

let sequence = 0;

/**
 * A unique identity for one spec's actor (e.g. `freshUser('owner-a')`). Uniqueness only
 * has to hold within a single suite run — global-setup truncates `users` (and every
 * other table) before the run starts, so nothing here needs to survive across runs.
 */
export function freshUser(label: string): TestUser {
  sequence += 1;
  const id = `${Date.now()}-${sequence}`;
  return {
    email: `e2e-${label}-${id}@example.test`,
    password: 'correct horse battery staple',
    fullName: `E2E ${label} ${id}`,
  };
}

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
