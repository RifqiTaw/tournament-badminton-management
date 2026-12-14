ALTER TABLE "relay_segments" DROP CONSTRAINT "chk_relay_segment_lineups";--> statement-breakpoint
ALTER TABLE "relay_states" ADD COLUMN "segment_kinds" jsonb;--> statement-breakpoint
ALTER TABLE "tournament_categories" ADD COLUMN "relay_segments" jsonb;--> statement-breakpoint
ALTER TABLE "relay_segments" ADD CONSTRAINT "chk_relay_segment_lineups" CHECK (cardinality("relay_segments"."home_lineup") in (1, 2) and cardinality("relay_segments"."away_lineup") = cardinality("relay_segments"."home_lineup") and array_position("relay_segments"."home_lineup", null) is null and array_position("relay_segments"."away_lineup", null) is null and "relay_segments"."home_lineup"[1] <> "relay_segments"."home_lineup"[2] and "relay_segments"."away_lineup"[1] <> "relay_segments"."away_lineup"[2] and not ("relay_segments"."home_lineup" && "relay_segments"."away_lineup"));--> statement-breakpoint
ALTER TABLE "relay_states" ADD CONSTRAINT "chk_relay_segment_kinds" CHECK ("relay_states"."segment_kinds" is null or (jsonb_typeof("relay_states"."segment_kinds") = 'array' and jsonb_array_length("relay_states"."segment_kinds") = cardinality("relay_states"."checkpoints")));--> statement-breakpoint
ALTER TABLE "tournament_categories" ADD CONSTRAINT "chk_categories_relay_segments" CHECK ("tournament_categories"."relay_segments" is null or ("tournament_categories"."relay_checkpoints" is not null and jsonb_typeof("tournament_categories"."relay_segments") = 'array' and jsonb_array_length("tournament_categories"."relay_segments") = cardinality("tournament_categories"."relay_checkpoints")));--> statement-breakpoint
-- The segment kinds are part of the snapshot, as immutable as the checkpoints (hand-written, like 0015).
CREATE OR REPLACE FUNCTION guard_relay_state() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM matches m JOIN tournament_categories c ON c.id = m.category_id
    WHERE m.id = NEW.match_id AND m.kind = 'SINGLE' AND c.team_match_format = 'RELAY'
      AND m.home_sets_won = 0 AND m.away_sets_won = 0
      AND NOT EXISTS (SELECT 1 FROM match_sets s WHERE s.match_id = m.id)
    FOR UPDATE OF m;
  IF NOT FOUND THEN RAISE EXCEPTION 'Relay requires a TEAM RELAY single fixture without sets' USING ERRCODE = '23514'; END IF;
  IF TG_OP = 'UPDATE' AND (NEW.checkpoints IS DISTINCT FROM OLD.checkpoints OR NEW.segment_kinds IS DISTINCT FROM OLD.segment_kinds OR NEW.match_id <> OLD.match_id) THEN
    RAISE EXCEPTION 'Relay snapshot is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
