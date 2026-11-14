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
import { communities, groups, matches, matchSets, relayStates, stages, tournamentCategories, users } from '../../src/schema.js';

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
    await database.db.insert(users).values({ id: userId, email: 'relay-migration@example.test', fullName: 'Test', passwordHash: 'test' });
    await database.db.insert(communities).values({ id: communityId, name: 'Test', slug: 'test', createdBy: userId });
    // Raw SQL for tables that later migrations extend: the current Drizzle schema names
    // columns this 0014-level database does not have yet.
    await database.client`insert into tournaments (id, community_id, name, slug, draw_seed, created_by) values (${tournamentId}, ${communityId}, 'Test', 'test', 1, ${userId})`;
    // Use SQL before 0015: current Drizzle schema already includes the new column.
    await database.client`insert into tournament_categories (id, tournament_id, name, code, discipline, format) values (${categoryId}, ${tournamentId}, 'Individual', 'I', 'DOUBLES', 'GROUP_KNOCKOUT')`;
    await database.client`insert into tournament_categories (id, tournament_id, name, code, discipline, competition_mode, roster_size, team_match_format, format) values (${randomUUID()}, ${tournamentId}, 'Normal', 'N', 'DOUBLES', 'TEAM', 4, 'NORMAL', 'GROUP_KNOCKOUT')`;
    await database.db.insert(stages).values({ id: stageId, categoryId, sequence: 1, name: 'Groups', type: 'GROUP' });
    await database.db.insert(groups).values({ id: groupId, stageId, categoryId, name: 'A', displayOrder: 0 });
    await database.client`insert into matches (id, tournament_id, category_id, stage_id, group_id, round_number, round_label, match_number, scoring_rules_snapshot, revision) values (${matchId}, ${tournamentId}, ${categoryId}, ${stageId}, ${groupId}, 1, 'Group', 1, '{}'::jsonb, 7)`;
    await database.db.insert(matchSets).values({ id: randomUUID(), matchId, setNumber: 1, homeScore: 8, awayScore: 6 });
    const matchColumns = () => database!.client`select id, tournament_id, category_id, kind, status, revision, home_sets_won, away_sets_won, scheduled_at, court_id from matches order by id`;
    const before = await matchColumns();
    const setsBefore = await database.db.select().from(matchSets);
    await runMigrations(url.toString());
    await runMigrations(url.toString()); // normal migrator reruns are harmless
    expect(await matchColumns()).toEqual(before);
    expect((await database.db.select().from(matches))[0]).toMatchObject({ revision: 7, kind: 'SINGLE' });
    expect(await database.db.select().from(matchSets)).toEqual(setsBefore);
    expect(await database.db.select().from(relayStates)).toEqual([]);
    expect((await database.db.select().from(tournamentCategories)).every((row) => row.relayCheckpoints === null)).toBe(true);
  } finally {
    await database?.client.end();
    await admin.unsafe(`DROP DATABASE IF EXISTS "${name}"`);
    await admin.end();
    await rm(folder, { recursive: true, force: true });
  }
}, 30_000);
