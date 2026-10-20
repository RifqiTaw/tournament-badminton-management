CREATE TYPE "public"."match_kind" AS ENUM('SINGLE', 'TIE', 'RUBBER');--> statement-breakpoint
CREATE TYPE "public"."team_match_format" AS ENUM('NORMAL', 'RELAY');--> statement-breakpoint
ALTER TABLE "matches" DROP CONSTRAINT "chk_matches_structure";--> statement-breakpoint
DROP INDEX "uniq_court_in_progress";--> statement-breakpoint
ALTER TABLE "matches" ADD COLUMN "kind" "match_kind" DEFAULT 'SINGLE' NOT NULL;--> statement-breakpoint
ALTER TABLE "matches" ADD COLUMN "parent_match_id" uuid;--> statement-breakpoint
ALTER TABLE "matches" ADD COLUMN "rubber_number" smallint;--> statement-breakpoint
ALTER TABLE "matches" ADD COLUMN "rubber_discipline" "discipline";--> statement-breakpoint
ALTER TABLE "matches" ADD COLUMN "home_lineup" jsonb;--> statement-breakpoint
ALTER TABLE "matches" ADD COLUMN "away_lineup" jsonb;--> statement-breakpoint
ALTER TABLE "matches" ADD COLUMN "home_rubbers_won" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "matches" ADD COLUMN "away_rubbers_won" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "tournament_categories" ADD COLUMN "team_match_format" "team_match_format";--> statement-breakpoint
ALTER TABLE "tournament_categories" ADD COLUMN "tie_rubbers" jsonb;--> statement-breakpoint
-- TEAM categories created before 0014 could only ever become NORMAL ties; rubbers stay unset until the organiser configures them.
UPDATE "tournament_categories" SET "team_match_format" = 'NORMAL' WHERE "competition_mode" = 'TEAM' AND "team_match_format" IS NULL;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_parent_match_id_matches_id_fk" FOREIGN KEY ("parent_match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uniq_matches_parent_rubber" ON "matches" USING btree ("parent_match_id","rubber_number") WHERE "matches"."parent_match_id" is not null;--> statement-breakpoint
CREATE INDEX "idx_matches_parent" ON "matches" USING btree ("parent_match_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uniq_court_in_progress" ON "matches" USING btree ("court_id") WHERE "matches"."status" = 'IN_PROGRESS' and "matches"."court_id" is not null and "matches"."kind" <> 'TIE';--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "chk_matches_lineups" CHECK (("matches"."home_lineup" is null or jsonb_typeof("matches"."home_lineup") = 'array') and ("matches"."away_lineup" is null or jsonb_typeof("matches"."away_lineup") = 'array') and ("matches"."kind" = 'RUBBER' or ("matches"."home_lineup" is null and "matches"."away_lineup" is null)));--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "chk_matches_rubbers_won" CHECK ("matches"."home_rubbers_won" >= 0 and "matches"."away_rubbers_won" >= 0 and ("matches"."kind" = 'TIE' or ("matches"."home_rubbers_won" = 0 and "matches"."away_rubbers_won" = 0)));--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "chk_matches_structure" CHECK (("matches"."kind" = 'RUBBER' and "matches"."parent_match_id" is not null and "matches"."rubber_number" is not null and "matches"."rubber_discipline" is not null and "matches"."group_id" is null and "matches"."bracket_id" is null and "matches"."bracket_slot_id" is null) or ("matches"."kind" <> 'RUBBER' and "matches"."parent_match_id" is null and "matches"."rubber_number" is null and "matches"."rubber_discipline" is null and (("matches"."group_id" is not null and "matches"."bracket_id" is null and "matches"."bracket_slot_id" is null) or ("matches"."group_id" is null and "matches"."bracket_id" is not null and "matches"."bracket_slot_id" is not null))));--> statement-breakpoint
ALTER TABLE "tournament_categories" ADD CONSTRAINT "chk_categories_team_match_format" CHECK (("tournament_categories"."competition_mode" = 'TEAM') = ("tournament_categories"."team_match_format" is not null));--> statement-breakpoint
ALTER TABLE "tournament_categories" ADD CONSTRAINT "chk_categories_tie_rubbers" CHECK ("tournament_categories"."tie_rubbers" is null or ("tournament_categories"."team_match_format" = 'NORMAL' and jsonb_typeof("tournament_categories"."tie_rubbers") = 'array' and jsonb_array_length("tournament_categories"."tie_rubbers") % 2 = 1));