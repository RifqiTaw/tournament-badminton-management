import { fileURLToPath } from 'node:url';

import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';

import { e2eDatabaseUrl, e2eMaintenanceDatabaseUrl } from './fixtures.js';

/**
 * Every table a suite run can touch, truncated together — `restart identity cascade`
 * handles ordering regardless of how they're listed. Includes the multi-community
 * tables (MC-11): a stale community/membership/invitation from a previous run must
 * not leak into this one any more than a stale tournament would.
 */
const RESET_TABLES = `
  truncate table
    idempotency_records, refresh_sessions, audit_log, scorer_assignments,
    tie_break_decisions, standings_snapshots, match_sets, matches,
    bracket_slots, bracket_rounds, brackets, group_memberships, groups,
    stages, team_members, registrations, teams,
    player_affiliations, clubs, player_stewardships, community_player_profiles, players,
    tournament_configurations, tournament_categories, courts, tournaments,
    community_invitations, community_memberships, communities, users
  restart identity cascade
`;

export async function ensureDatabaseExists(): Promise<void> {
  const databaseName = new URL(e2eDatabaseUrl()).pathname.replace(/^\//, '');
  const maintenance = postgres(e2eMaintenanceDatabaseUrl(), { max: 1 });
  try {
    const existing = await maintenance`select 1 from pg_database where datname = ${databaseName}`;
    if (existing.length === 0) await maintenance.unsafe(`create database ${databaseName}`);
  } finally {
    await maintenance.end();
  }
}

export async function migrateDatabase(): Promise<void> {
  const client = postgres(e2eDatabaseUrl(), { max: 1 });
  try {
    const { drizzle } = await import('drizzle-orm/postgres-js');
    await migrate(drizzle(client), {
      migrationsFolder: fileURLToPath(new URL('../../packages/database/migrations', import.meta.url)),
    });
  } finally {
    await client.end();
  }
}

/**
 * No more role-seeded accounts (MC-11 removed the last one): every identity in this
 * suite registers itself through the real API, exactly like a real signup, so global
 * setup only has to guarantee an empty, migrated database — never insert a user into it.
 */
async function resetDatabase(): Promise<void> {
  const client = postgres(e2eDatabaseUrl(), { max: 1 });
  try {
    await client.unsafe(RESET_TABLES);
  } finally {
    await client.end();
  }
}

/**
 * Playwright starts `config.webServer` and waits for it to answer healthy **before**
 * running this file (its plugin task order runs webServer setup ahead of `globalSetup`
 * — confirmed against the installed Playwright's own task list construction) — and the
 * API's `/health` does a real `select 1` against this exact database. On a first run
 * against a database that does not exist yet, that means the webServer can never
 * become healthy in time for this file to ever run and create it: a real chicken-and-
 * egg bug, not a flaky timing issue. `ensureDatabaseExists`/`migrateDatabase` are
 * therefore also run standalone, before Playwright starts at all, via the `pretest:e2e`
 * npm script (`prepare-database.ts`) — repeating them here is redundant but harmless,
 * and keeps this file self-sufficient for anyone invoking the CLI directly against an
 * environment where the npm hook already ran.
 */
export default async function globalSetup(): Promise<void> {
  await ensureDatabaseExists();
  await migrateDatabase();
  await resetDatabase();
}
