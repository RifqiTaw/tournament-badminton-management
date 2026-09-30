-- Player directory migration: backfill step (data only, no schema change).
--
-- Every statement is idempotent (only fills what is missing, never overwrites), so this
-- file is also re-executed after the application cutover by `npm run db:backfill:players`
-- to cover rows an older application version wrote between migration and cutover.
--
-- Deliberately NOT done here:
--   * no Club rows are created from free-text `players.club` — equal names are not proof
--     of the same club; the text is preserved and shown only as an unverified label
--   * private data is copied only to the provenance community's profile, never to
--     communities that merely registered the player
--   * the legacy `players` private columns are left intact for the previous application
--     version; a later contract migration drops them
--   * "Migrated Community" stays an organiser tenant; it is not turned into a Club

-- 1. The provenance community becomes the initial steward.
INSERT INTO player_stewardships (id, community_id, player_id, grant_reason, granted_by, granted_at)
SELECT md5(random()::text || clock_timestamp()::text)::uuid, p.community_id, p.id, 'BACKFILL_PROVENANCE', NULL, p.created_at
FROM players p
WHERE p.community_id IS NOT NULL
ON CONFLICT (community_id, player_id) DO NOTHING;
--> statement-breakpoint

-- 2. Private fields move to the provenance community's private profile only.
INSERT INTO community_player_profiles (id, community_id, player_id, contact_email, contact_phone, birth_date, gender, notes, created_at, updated_at)
SELECT md5(random()::text || clock_timestamp()::text)::uuid, p.community_id, p.id, p.contact_email, p.contact_phone, p.birth_date, p.gender, NULL, p.created_at, now()
FROM players p
WHERE p.community_id IS NOT NULL
  AND (p.contact_email IS NOT NULL OR p.contact_phone IS NOT NULL OR p.birth_date IS NOT NULL OR p.gender IS NOT NULL)
ON CONFLICT (community_id, player_id) DO NOTHING;
--> statement-breakpoint

-- 3. Registration snapshots, rebuilt from the best data available now. Marked
--    source = 'BACKFILL': the event-time values may already have changed and cannot be
--    reconstructed, so these are best-effort, not authoritative history.
UPDATE registrations r
SET player_one_snapshot = jsonb_build_object(
  'schemaVersion', 1,
  'source', 'BACKFILL',
  'capturedAt', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'playerId', p.id,
  'fullName', p.full_name,
  'displayName', p.display_name,
  'gradeLabel', p.grade_label,
  'gradeScheme', p.grade_scheme,
  'club', COALESCE(
    (SELECT jsonb_build_object('id', c.id, 'name', c.name)
       FROM player_affiliations a JOIN clubs c ON c.id = a.club_id
      WHERE a.player_id = p.id AND a.is_primary AND a.ended_at IS NULL
      LIMIT 1),
    CASE WHEN p.club IS NULL OR btrim(p.club) = '' THEN NULL ELSE jsonb_build_object('id', NULL, 'name', p.club) END
  ),
  'city', p.city,
  'country', p.country
)
FROM players p
WHERE p.id = r.player_one_id AND r.player_one_snapshot IS NULL;
--> statement-breakpoint

UPDATE registrations r
SET player_two_snapshot = jsonb_build_object(
  'schemaVersion', 1,
  'source', 'BACKFILL',
  'capturedAt', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'playerId', p.id,
  'fullName', p.full_name,
  'displayName', p.display_name,
  'gradeLabel', p.grade_label,
  'gradeScheme', p.grade_scheme,
  'club', COALESCE(
    (SELECT jsonb_build_object('id', c.id, 'name', c.name)
       FROM player_affiliations a JOIN clubs c ON c.id = a.club_id
      WHERE a.player_id = p.id AND a.is_primary AND a.ended_at IS NULL
      LIMIT 1),
    CASE WHEN p.club IS NULL OR btrim(p.club) = '' THEN NULL ELSE jsonb_build_object('id', NULL, 'name', p.club) END
  ),
  'city', p.city,
  'country', p.country
)
FROM players p
WHERE p.id = r.player_two_id AND r.player_two_id IS NOT NULL AND r.player_two_snapshot IS NULL;
--> statement-breakpoint

-- 4. Team member snapshots: copy the confirming registration's snapshot for the same
--    position when one exists (keeps both views consistent) ...
UPDATE team_members tm
SET snapshot = CASE tm.position WHEN 1 THEN r.player_one_snapshot ELSE r.player_two_snapshot END
FROM registrations r
WHERE r.team_id = tm.team_id
  AND tm.snapshot IS NULL
  AND (CASE tm.position WHEN 1 THEN r.player_one_snapshot ELSE r.player_two_snapshot END) IS NOT NULL
  AND (CASE tm.position WHEN 1 THEN r.player_one_id ELSE r.player_two_id END) = tm.player_id;
--> statement-breakpoint

--    ... otherwise (a team with no linked registration) rebuild from the player row.
UPDATE team_members tm
SET snapshot = jsonb_build_object(
  'schemaVersion', 1,
  'source', 'BACKFILL',
  'capturedAt', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'playerId', p.id,
  'fullName', p.full_name,
  'displayName', p.display_name,
  'gradeLabel', p.grade_label,
  'gradeScheme', p.grade_scheme,
  'club', COALESCE(
    (SELECT jsonb_build_object('id', c.id, 'name', c.name)
       FROM player_affiliations a JOIN clubs c ON c.id = a.club_id
      WHERE a.player_id = p.id AND a.is_primary AND a.ended_at IS NULL
      LIMIT 1),
    CASE WHEN p.club IS NULL OR btrim(p.club) = '' THEN NULL ELSE jsonb_build_object('id', NULL, 'name', p.club) END
  ),
  'city', p.city,
  'country', p.country
)
FROM players p
WHERE p.id = tm.player_id AND tm.snapshot IS NULL;
