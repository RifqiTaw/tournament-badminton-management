-- Multi-community migration: backfill step (data only, no schema change).
--
-- A database created before this migration may hold single-tenant data with no
-- notion of a community. This step is a no-op on a fresh, empty database (every
-- EXISTS check below is false) and, on an existing database, deterministically
-- attaches all pre-existing data to one "migrated" community so nothing is
-- silently orphaned or destroyed:
--   - every existing user becomes a member of it (prior ADMIN -> OWNER, so they
--     retain full control of what they already administered; prior SCORER ->
--     MEMBER, since their scoring authority already lives in scorer_assignments,
--     which this migration does not touch)
--   - every existing tournament and player is attached to it
--
-- The community_id columns this fills are still nullable at this point; the
-- following migration (contract) enforces NOT NULL once this has run.
DO $$
DECLARE
  default_community_id uuid := '00000000-0000-7000-8000-000000000001';
  has_existing_data boolean;
BEGIN
  SELECT EXISTS(SELECT 1 FROM users) OR EXISTS(SELECT 1 FROM tournaments) OR EXISTS(SELECT 1 FROM players)
    INTO has_existing_data;

  IF NOT has_existing_data THEN
    RETURN;
  END IF;

  INSERT INTO communities (id, name, slug, created_by, created_at, updated_at)
  SELECT
    default_community_id,
    'Migrated Community',
    'migrated-community',
    (SELECT id FROM users WHERE role = 'ADMIN' ORDER BY created_at ASC LIMIT 1),
    now(),
    now()
  WHERE NOT EXISTS (SELECT 1 FROM communities WHERE id = default_community_id);

  INSERT INTO community_memberships (id, community_id, user_id, role, created_at, updated_at)
  SELECT
    md5(random()::text || clock_timestamp()::text)::uuid,
    default_community_id,
    u.id,
    CASE WHEN u.role = 'ADMIN' THEN 'OWNER' ELSE 'MEMBER' END::community_role,
    now(),
    now()
  FROM users u
  WHERE NOT EXISTS (
    SELECT 1 FROM community_memberships cm
    WHERE cm.community_id = default_community_id AND cm.user_id = u.id
  );

  UPDATE tournaments SET community_id = default_community_id WHERE community_id IS NULL;
  UPDATE players SET community_id = default_community_id WHERE community_id IS NULL;
END $$;
