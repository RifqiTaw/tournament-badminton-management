import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { expect, it } from 'vitest';
import { testDatabaseUrl } from '../../src/config.js';
import { runMigrations } from '../../src/migrate.js';

/**
 * Migration 0016 is additive: existing tournaments keep the rule they were scheduled
 * under (no rest, no buffer), existing bookings keep their court and time with no
 * duration snapshot or lock, and only tournaments created afterwards start at 20 minutes.
 */
it('migrates from empty through 0015, then adds scheduling without reinterpreting existing data', async () => {
  const name = `scheduling_migration_${randomUUID().replaceAll('-', '')}`;
  const admin = postgres(testDatabaseUrl(), { max: 1, onnotice: () => {} });
  const url = new URL(testDatabaseUrl());
  url.pathname = `/${name}`;
  const folder = await mkdtemp(join(tmpdir(), 'scheduling-migration-'));
  const source = fileURLToPath(new URL('../../migrations/', import.meta.url));
  let client: ReturnType<typeof postgres> | undefined;
  try {
    await admin.unsafe(`CREATE DATABASE "${name}"`);
    const journal = JSON.parse(await readFile(join(source, 'meta/_journal.json'), 'utf8')) as { entries: { idx: number; tag: string }[] };
    journal.entries = journal.entries.filter((entry) => entry.idx <= 15);
    await mkdir(join(folder, 'meta'));
    await writeFile(join(folder, 'meta/_journal.json'), JSON.stringify(journal));
    for (const entry of journal.entries) await copyFile(join(source, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
    await runMigrations(url.toString(), folder);

    client = postgres(url.toString(), { max: 1, onnotice: () => {} });
    const [userId, communityId, tournamentId, categoryId, stageId, groupId, courtId, matchId] = Array.from({ length: 8 }, () => randomUUID());
    await client`insert into users (id, email, full_name, password_hash) values (${userId!}, 'scheduling-migration@example.test', 'Test', 'test')`;
    await client`insert into communities (id, name, slug, created_by) values (${communityId!}, 'Test', 'test', ${userId!})`;
    await client`insert into tournaments (id, community_id, name, slug, draw_seed, match_duration_minutes) values (${tournamentId!}, ${communityId!}, 'Lama', 'lama', 1, 40)`;
    await client`insert into tournament_categories (id, tournament_id, name, code, discipline, format) values (${categoryId!}, ${tournamentId!}, 'Tunggal', 'TS', 'SINGLES', 'GROUP_KNOCKOUT')`;
    await client`insert into stages (id, category_id, sequence, name, type) values (${stageId!}, ${categoryId!}, 1, 'Grup', 'GROUP')`;
    await client`insert into groups (id, stage_id, category_id, name, display_order) values (${groupId!}, ${stageId!}, ${categoryId!}, 'A', 0)`;
    await client`insert into courts (id, tournament_id, name) values (${courtId!}, ${tournamentId!}, 'Lapangan 1')`;
    await client`insert into matches (id, tournament_id, category_id, stage_id, group_id, round_number, round_label, match_number, scoring_rules_snapshot, court_id, scheduled_at, revision)
      values (${matchId!}, ${tournamentId!}, ${categoryId!}, ${stageId!}, ${groupId!}, 1, 'Putaran 1', 1, '{}'::jsonb, ${courtId!}, '2026-11-04T02:00:00Z', 3)`;
    const booking = () => client!`select id, court_id, scheduled_at, revision, status from matches order by id`;
    const before = await booking();

    await runMigrations(url.toString());
    await runMigrations(url.toString()); // a rerun is harmless

    expect(await booking()).toEqual(before);
    const [existing] = await client`select min_rest_minutes, schedule_buffer_minutes, schedule_revision, match_duration_minutes from tournaments where id = ${tournamentId!}`;
    expect(existing).toEqual({ min_rest_minutes: 0, schedule_buffer_minutes: 0, schedule_revision: 0, match_duration_minutes: 40 });
    const [match] = await client`select planned_duration_minutes, schedule_locked_at, schedule_locked_by from matches where id = ${matchId!}`;
    expect(match).toEqual({ planned_duration_minutes: null, schedule_locked_at: null, schedule_locked_by: null });
    const [category] = await client`select match_duration_minutes from tournament_categories where id = ${categoryId!}`;
    expect(category).toEqual({ match_duration_minutes: null });

    const freshId = randomUUID();
    await client`insert into tournaments (id, community_id, name, slug, draw_seed) values (${freshId}, ${communityId!}, 'Baru', 'baru', 2)`;
    const [fresh] = await client`select min_rest_minutes, schedule_buffer_minutes, schedule_revision from tournaments where id = ${freshId}`;
    expect(fresh).toEqual({ min_rest_minutes: 20, schedule_buffer_minutes: 0, schedule_revision: 0 });
  } finally {
    await client?.end();
    await admin.unsafe(`DROP DATABASE IF EXISTS "${name}"`);
    await admin.end();
    await rm(folder, { recursive: true, force: true });
  }
}, 30_000);
