CREATE TABLE "team_roster_members" (
	"id" uuid PRIMARY KEY NOT NULL,
	"team_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"player_id" uuid NOT NULL,
	"position" smallint NOT NULL,
	"snapshot" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uniq_team_roster_members_position" UNIQUE("team_id","position"),
	CONSTRAINT "uniq_team_roster_members_player" UNIQUE("team_id","player_id"),
	CONSTRAINT "uniq_team_roster_members_category_player" UNIQUE("category_id","player_id"),
	CONSTRAINT "chk_team_roster_members_position" CHECK ("team_roster_members"."position" >= 1),
	CONSTRAINT "chk_team_roster_members_snapshot" CHECK ("team_roster_members"."snapshot" is null or jsonb_typeof("team_roster_members"."snapshot") = 'object')
);
--> statement-breakpoint
ALTER TABLE "tournament_categories" ADD COLUMN "roster_size" integer;--> statement-breakpoint
ALTER TABLE "team_roster_members" ADD CONSTRAINT "team_roster_members_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_roster_members" ADD CONSTRAINT "fk_team_roster_members_team_category" FOREIGN KEY ("team_id","category_id") REFERENCES "public"."teams"("id","category_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_team_roster_members_player" ON "team_roster_members" USING btree ("player_id");--> statement-breakpoint
ALTER TABLE "tournament_categories" ADD CONSTRAINT "chk_categories_roster_size" CHECK ("tournament_categories"."roster_size" is null or "tournament_categories"."roster_size" >= 1);--> statement-breakpoint
ALTER TABLE "tournament_categories" ADD CONSTRAINT "chk_categories_roster_size_required" CHECK ("tournament_categories"."competition_mode" <> 'TEAM' or "tournament_categories"."roster_size" is not null);