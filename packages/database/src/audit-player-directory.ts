import { sql } from 'drizzle-orm';
import { createDatabase } from './connection.js';

// Read-only integrity audit for the player directory migration. Every check is a
// SELECT; nothing is written. A non-zero "problem" count needs investigation before the
// later contract migration drops the legacy player columns.
interface Check {
  readonly label: string;
  readonly kind: 'problem' | 'info';
  readonly query: ReturnType<typeof sql>;
}

const checks: readonly Check[] = [
  { label: 'players with provenance but no stewardship', kind: 'problem', query: sql`select count(*)::int as value from players p where p.community_id is not null and not exists (select 1 from player_stewardships s where s.player_id = p.id and s.community_id = p.community_id)` },
  // Legitimate once a steward community is deleted; worth knowing, not a migration fault.
  { label: 'players with no steward at all', kind: 'info', query: sql`select count(*)::int as value from players p where not exists (select 1 from player_stewardships s where s.player_id = p.id)` },
  { label: 'legacy private data not present in provenance profile', kind: 'problem', query: sql`select count(*)::int as value from players p where p.community_id is not null and (p.contact_email is not null or p.contact_phone is not null or p.birth_date is not null or p.gender is not null) and not exists (select 1 from community_player_profiles pr where pr.player_id = p.id and pr.community_id = p.community_id)` },
  { label: 'registrations missing player one snapshot', kind: 'problem', query: sql`select count(*)::int as value from registrations where player_one_snapshot is null` },
  { label: 'registrations missing player two snapshot', kind: 'problem', query: sql`select count(*)::int as value from registrations where player_two_id is not null and player_two_snapshot is null` },
  { label: 'team members missing snapshot', kind: 'problem', query: sql`select count(*)::int as value from team_members where snapshot is null` },
  { label: 'snapshots whose playerId disagrees with the row', kind: 'problem', query: sql`select (select count(*) from registrations where player_one_snapshot->>'playerId' <> player_one_id::text or player_two_snapshot->>'playerId' <> player_two_id::text) + (select count(*) from team_members where snapshot->>'playerId' <> player_id::text) as value` },
  { label: 'players with more than one current primary affiliation', kind: 'problem', query: sql`select count(*)::int as value from (select player_id from player_affiliations where is_primary and ended_at is null group by player_id having count(*) > 1) duplicates` },
  { label: 'players with legacy free-text club and no affiliation', kind: 'info', query: sql`select count(*)::int as value from players p where p.club is not null and not exists (select 1 from player_affiliations a where a.player_id = p.id and a.ended_at is null)` },
  { label: 'backfilled registration snapshots', kind: 'info', query: sql`select count(*)::int as value from registrations where player_one_snapshot->>'source' = 'BACKFILL'` },
  { label: 'players still holding legacy private columns (dropped by contract)', kind: 'info', query: sql`select count(*)::int as value from players where contact_email is not null or contact_phone is not null or birth_date is not null or gender is not null` },
];

const connection = createDatabase();
let problems = 0;
try {
  for (const check of checks) {
    const rows = await connection.db.execute<{ value: number }>(check.query);
    const value = Number(rows[0]?.value ?? 0);
    if (check.kind === 'problem' && value > 0) problems += 1;
    console.log(`${check.kind === 'problem' ? (value > 0 ? 'FAIL' : ' ok ') : 'info'}  ${String(value).padStart(6)}  ${check.label}`);
  }
} finally {
  await connection.client.end();
}
if (problems > 0) {
  console.error(`\n${problems} integrity check(s) failed.`);
  process.exitCode = 1;
}
