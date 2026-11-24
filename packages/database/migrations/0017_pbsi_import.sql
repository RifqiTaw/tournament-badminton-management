CREATE TABLE "import_event_aliases" (
	"tournament_id" uuid NOT NULL,
	"source" text NOT NULL,
	"category_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pk_import_event_aliases" PRIMARY KEY("tournament_id","source")
);
--> statement-breakpoint
CREATE TABLE "import_team_aliases" (
	"category_id" uuid NOT NULL,
	"source" text NOT NULL,
	"team_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pk_import_team_aliases" PRIMARY KEY("category_id","source")
);
--> statement-breakpoint
ALTER TABLE "matches" DROP CONSTRAINT "chk_matches_structure";--> statement-breakpoint
ALTER TABLE "matches" ADD COLUMN "external_ref" text;--> statement-breakpoint
ALTER TABLE "matches" ADD COLUMN "play_order" integer;--> statement-breakpoint
ALTER TABLE "matches" ADD COLUMN "called_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tournament_categories" ADD COLUMN "schedule_source" text DEFAULT 'APP' NOT NULL;--> statement-breakpoint
ALTER TABLE "import_event_aliases" ADD CONSTRAINT "import_event_aliases_tournament_id_tournaments_id_fk" FOREIGN KEY ("tournament_id") REFERENCES "public"."tournaments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_event_aliases" ADD CONSTRAINT "fk_import_event_aliases_category" FOREIGN KEY ("category_id","tournament_id") REFERENCES "public"."tournament_categories"("id","tournament_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_team_aliases" ADD CONSTRAINT "import_team_aliases_category_id_tournament_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."tournament_categories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_team_aliases" ADD CONSTRAINT "fk_import_team_aliases_team" FOREIGN KEY ("team_id","category_id") REFERENCES "public"."teams"("id","category_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uniq_matches_external_ref" ON "matches" USING btree ("category_id","external_ref") WHERE "matches"."external_ref" is not null;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "chk_matches_structure" CHECK (("matches"."kind" = 'RUBBER' and "matches"."parent_match_id" is not null and "matches"."rubber_number" is not null and "matches"."rubber_discipline" is not null and "matches"."group_id" is null and "matches"."bracket_id" is null and "matches"."bracket_slot_id" is null) or ("matches"."kind" <> 'RUBBER' and "matches"."parent_match_id" is null and "matches"."rubber_number" is null and "matches"."rubber_discipline" is null and (("matches"."group_id" is not null and "matches"."bracket_id" is null and "matches"."bracket_slot_id" is null) or ("matches"."group_id" is null and "matches"."bracket_id" is not null and "matches"."bracket_slot_id" is not null) or ("matches"."group_id" is null and "matches"."bracket_id" is null and "matches"."bracket_slot_id" is null and "matches"."external_ref" is not null))));--> statement-breakpoint
ALTER TABLE "tournament_categories" ADD CONSTRAINT "chk_categories_schedule_source" CHECK ("tournament_categories"."schedule_source" in ('APP', 'IMPORT'));