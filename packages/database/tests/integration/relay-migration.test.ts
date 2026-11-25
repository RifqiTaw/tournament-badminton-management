import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { expect, it } from 'vitest';
import { testDatabaseUrl } from '../../src/config.js';
import { createDatabase } from '../../src/connection.js';
import { runMigrations } from '../../src/migrate.js';
import { relayStates, tournamentCategories } from '../../src/schema.js';

it('migrates from empty through 0014, then preserves existing fixtures and sets through 0015', async () => {
  const name = `relay_migration_${randomUUID().replaceAll('-', '')}`;
  const admin = postgres(testDatabaseUrl(), { max: 1, onnotice: () => {} });
  const url = new URL(testDatabaseUrl());
  url.pathname = `/${name}`;
  const folder = await mkdtemp(join(tmpdir(), 'relay-migration-'));
  const source = fileURLToPath(new URL('../../migrations/', import.meta.url));
  let database: ReturnType<typeof createDatabase> | undefined;
  try {
    await admin.unsafe(`CREATE DATABASE "${name}"`);
    const journal = JSON.parse(await readFile(join(source, 'meta/_journal.json'), 'utf8')) as { entries: { idx: number; tag: string }[] };
    journal.entries = journal.entries.filter((entry) => entry.idx <= 14);
    await mkdir(join(folder, 'meta'));
    await writeFile(join(folder, 'meta/_journal.json'), JSON.stringify(journal));
    for (const entry of journal.entries) await copyFile(join(source, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
    await runMigrations(url.toString(), folder);
    database = createDatabase(url.toString());
    const userId = randomUUID();
    const communityId = randomUUID();
    const tournamentId = randomUUID();
    const categoryId = randomUUID();
    const stageId = randomUUID();
    const groupId = randomUUID();
    const matchId = randomUUID();
    // Plain SQL until the database is fully migrated: the Drizzle schema names every
    // column of the current schema, including ones later migrations add.
    await database.client`insert into users (id, email, full_name, password_hash) values (${userId}, 'relay-migration@example.test', 'Test', 'test')`;
    await database.client`insert into communities (id, name, slug, created_by) values (${communityId}, 'Test', 'test', ${userId})`;
    await database.client`insert into tournaments (id, community_id, name, slug, draw_seed, created_by) values (${tournamentId}, ${communityId}, 'Test', 'test', 1, ${userId})`;
    await database.client`insert into tournament_categories (id, tournament_id, name, code, discipline, format) values (${categoryId}, ${tournamentId}, 'Individual', 'I', 'DOUBLES', 'GROUP_KNOCKOUT')`;
    await database.client`insert into tournament_categories (id, tournament_id, name, code, discipline, competition_mode, roster_size, team_match_format, format) values (${randomUUID()}, ${tournamentId}, 'Normal', 'N', 'DOUBLES', 'TEAM', 4, 'NORMAL', 'GROUP_KNOCKOUT')`;
    await database.client`insert into stages (id, category_id, sequence, name, type) values (${stageId}, ${categoryId}, 1, 'Groups', 'GROUP')`;
    await database.client`insert into groups (id, stage_id, category_id, name, display_order) values (${groupId}, ${stageId}, ${categoryId}, 'A', 0)`;
    await database.client`insert into matches (id, tournament_id, category_id, stage_id, group_id, round_number, round_label, match_number, scoring_rules_snapshot, revision) values (${matchId}, ${tournamentId}, ${categoryId}, ${stageId}, ${groupId}, 1, 'Group', 1, '{}'::jsonb, 7)`;
    await database.client`insert into match_sets (id, match_id, set_number, home_score, away_score) values (${randomUUID()}, ${matchId}, 1, 8, 6)`;
    const before = [...await database.client`select * from matches`];
    const setsBefore = [...await database.client`select * from match_sets`];
    await runMigrations(url.toString());
    await runMigrations(url.toString()); // normal migrator reruns are harmless
    // Every value that existed before is untouched; later migrations only add columns.
    const asBefore = (rows: Record<string, unknown>[], columns: string[]) => rows.map((row) => Object.fromEntries(columns.map((column) => [column, row[column]])));
    expect(asBefore([...await database.client`select * from matches`], Object.keys(before[0]!))).toEqual(before);
    expect(asBefore([...await database.client`select * from match_sets`], Object.keys(setsBefore[0]!))).toEqual(setsBefore);
    expect(await database.db.select().from(relayStates)).toEqual([]);
    expect((await database.db.select().from(tournamentCategories)).every((row) => row.relayCheckpoints === null)).toBe(true);
  } finally {
    await database?.client.end();
    await admin.unsafe(`DROP DATABASE IF EXISTS "${name}"`);
    await admin.end();
    await rm(folder, { recursive: true, force: true });
  }
}, 30_000);
