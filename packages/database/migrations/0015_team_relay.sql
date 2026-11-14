-- Custom immutable predicate shared by category configuration and match snapshots.
CREATE FUNCTION relay_checkpoints_valid(points integer[]) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(array_ndims(points) = 1 AND array_lower(points, 1) = 1
    AND cardinality(points) > 0 AND NOT EXISTS (
      SELECT 1 FROM unnest(points) WITH ORDINALITY AS p(value, n)
      WHERE value IS NULL OR value <= 0 OR (n > 1 AND value <= points[n::integer - 1])
    ), false)
$$;
--> statement-breakpoint
CREATE TABLE "relay_segments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"match_id" uuid NOT NULL,
	"segment_number" integer NOT NULL,
	"home_lineup" uuid[] NOT NULL,
	"away_lineup" uuid[] NOT NULL,
	"home_score" integer NOT NULL,
	"away_score" integer NOT NULL,
	CONSTRAINT "uniq_relay_segment_number" UNIQUE("match_id","segment_number"),
	CONSTRAINT "chk_relay_segment_number" CHECK ("relay_segments"."segment_number" > 0),
	CONSTRAINT "chk_relay_segment_scores" CHECK ("relay_segments"."home_score" >= 0 and "relay_segments"."away_score" >= 0),
	CONSTRAINT "chk_relay_segment_lineups" CHECK (cardinality("relay_segments"."home_lineup") = 2 and cardinality("relay_segments"."away_lineup") = 2 and array_position("relay_segments"."home_lineup", null) is null and array_position("relay_segments"."away_lineup", null) is null and "relay_segments"."home_lineup"[1] <> "relay_segments"."home_lineup"[2] and "relay_segments"."away_lineup"[1] <> "relay_segments"."away_lineup"[2] and not ("relay_segments"."home_lineup" && "relay_segments"."away_lineup"))
);
--> statement-breakpoint
CREATE TABLE "relay_states" (
	"match_id" uuid PRIMARY KEY NOT NULL,
	"checkpoints" integer[] NOT NULL,
	CONSTRAINT "chk_relay_checkpoints" CHECK (relay_checkpoints_valid("relay_states"."checkpoints"))
);
--> statement-breakpoint
ALTER TABLE "tournament_categories" ADD COLUMN "relay_checkpoints" integer[];--> statement-breakpoint
ALTER TABLE "relay_segments" ADD CONSTRAINT "relay_segments_match_id_relay_states_match_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."relay_states"("match_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relay_states" ADD CONSTRAINT "relay_states_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tournament_categories" ADD CONSTRAINT "chk_categories_relay_checkpoints" CHECK ("tournament_categories"."relay_checkpoints" is null or ("tournament_categories"."team_match_format" is not null and "tournament_categories"."team_match_format" = 'RELAY' and relay_checkpoints_valid("tournament_categories"."relay_checkpoints")));
--> statement-breakpoint
-- Cross-table guards are intentionally hand-written (Drizzle does not model triggers).
CREATE FUNCTION guard_relay_state() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM matches m JOIN tournament_categories c ON c.id = m.category_id
    WHERE m.id = NEW.match_id AND m.kind = 'SINGLE' AND c.team_match_format = 'RELAY'
      AND m.home_sets_won = 0 AND m.away_sets_won = 0
      AND NOT EXISTS (SELECT 1 FROM match_sets s WHERE s.match_id = m.id)
    FOR UPDATE OF m;
  IF NOT FOUND THEN RAISE EXCEPTION 'Relay requires a TEAM RELAY single fixture without sets' USING ERRCODE = '23514'; END IF;
  IF TG_OP = 'UPDATE' AND (NEW.checkpoints IS DISTINCT FROM OLD.checkpoints OR NEW.match_id <> OLD.match_id) THEN
    RAISE EXCEPTION 'Relay snapshot is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER guard_relay_state BEFORE INSERT OR UPDATE ON relay_states FOR EACH ROW EXECUTE PROCEDURE guard_relay_state();
--> statement-breakpoint
CREATE FUNCTION guard_relay_match_set() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM matches m JOIN tournament_categories c ON c.id = m.category_id
    WHERE m.id = NEW.match_id AND c.team_match_format = 'RELAY' FOR UPDATE OF m;
  IF FOUND THEN RAISE EXCEPTION 'Relay cannot contain MatchSets' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER guard_relay_match_set BEFORE INSERT OR UPDATE ON match_sets FOR EACH ROW EXECUTE PROCEDURE guard_relay_match_set();
