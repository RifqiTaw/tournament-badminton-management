import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { createDatabase, users } from '@tournament/database';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { sql } from 'drizzle-orm';
import argon2 from 'argon2';
import postgres from 'postgres';

import { ADMIN_USER, e2eDatabaseUrl, e2eMaintenanceDatabaseUrl, SCORER_USER } from './fixtures.js';

const RESET_TABLES = `
  truncate table
    idempotency_records, refresh_sessions, audit_log, scorer_assignments,
    tie_break_decisions, standings_snapshots, match_sets, matches,
    bracket_slots, bracket_rounds, brackets, group_memberships, groups,
    stages, team_members, registrations, teams, players,
    tournament_configurations, tournament_categories, courts, tournaments, users
  restart identity cascade
`;

async function ensureDatabaseExists(): Promise<void> {
  const databaseName = new URL(e2eDatabaseUrl()).pathname.replace(/^\//, '');
  const maintenance = postgres(e2eMaintenanceDatabaseUrl(), { max: 1 });
  try {
    const existing = await maintenance`select 1 from pg_database where datname = ${databaseName}`;
    if (existing.length === 0) await maintenance.unsafe(`create database ${databaseName}`);
  } finally {
    await maintenance.end();
  }
}

async function migrateDatabase(): Promise<void> {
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

async function seedUsers(): Promise<void> {
  const connection = createDatabase(e2eDatabaseUrl());
  try {
    await connection.db.execute(sql.raw(RESET_TABLES));
    for (const [role, account] of [['ADMIN', ADMIN_USER], ['SCORER', SCORER_USER]] as const) {
      await connection.db.insert(users).values({
        id: randomUUID(),
        email: account.email,
        passwordHash: await argon2.hash(account.password, { type: argon2.argon2id }),
        fullName: account.fullName,
        role,
      });
    }
  } finally {
    await connection.client.end();
  }
}

export default async function globalSetup(): Promise<void> {
  await ensureDatabaseExists();
  await migrateDatabase();
  await seedUsers();
}
