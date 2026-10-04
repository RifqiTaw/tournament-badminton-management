ALTER TABLE "tournament_categories" ADD COLUMN "format_chosen" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "tournaments" ADD COLUMN "match_duration_minutes" integer DEFAULT 30 NOT NULL;--> statement-breakpoint
-- Categories imported from TMS before this migration were given a placeholder format; until play starts, make the organiser choose.
UPDATE "tournament_categories" SET "format_chosen" = false WHERE "id" IN (SELECT "local_id" FROM "external_links" WHERE "source" = 'TMS' AND "entity_type" = 'CATEGORY') AND NOT EXISTS (SELECT 1 FROM "stages" WHERE "stages"."category_id" = "tournament_categories"."id" AND "stages"."status" <> 'PENDING');
