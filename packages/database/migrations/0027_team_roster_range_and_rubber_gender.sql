ALTER TABLE "matches" ADD COLUMN "rubber_gender" text;--> statement-breakpoint
ALTER TABLE "tournament_categories" ADD COLUMN "roster_max_size" integer;--> statement-breakpoint
-- Squads of existing team categories had to be exactly this size; keep that rule for them.
UPDATE "tournament_categories" SET "roster_max_size" = "roster_size" WHERE "competition_mode" = 'TEAM';--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "chk_matches_rubber_gender" CHECK ("matches"."rubber_gender" is null or ("matches"."kind" = 'RUBBER' and "matches"."rubber_gender" in ('MALE', 'FEMALE', 'MIXED')));--> statement-breakpoint
ALTER TABLE "tournament_categories" ADD CONSTRAINT "chk_categories_roster_max_size" CHECK ("tournament_categories"."roster_max_size" is null or ("tournament_categories"."roster_size" is not null and "tournament_categories"."roster_max_size" >= "tournament_categories"."roster_size"));