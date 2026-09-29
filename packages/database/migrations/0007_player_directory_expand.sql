CREATE TABLE "clubs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"city" text,
	"created_by_community_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_clubs_name" CHECK (length(btrim("clubs"."name")) > 0)
);
--> statement-breakpoint
CREATE TABLE "community_player_profiles" (
	"id" uuid PRIMARY KEY NOT NULL,
	"community_id" uuid NOT NULL,
	"player_id" uuid NOT NULL,
	"contact_email" text,
	"contact_phone" text,
	"birth_date" date,
	"gender" text,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uniq_community_player_profiles_scope" UNIQUE("community_id","player_id"),
	CONSTRAINT "chk_community_player_profiles_gender" CHECK ("community_player_profiles"."gender" is null or "community_player_profiles"."gender" in ('MALE', 'FEMALE', 'OTHER'))
);
--> statement-breakpoint
CREATE TABLE "player_affiliations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"player_id" uuid NOT NULL,
	"club_id" uuid NOT NULL,
	"is_primary" boolean DEFAULT true NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"recorded_by_community_id" uuid,
	"recorded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_player_affiliations_period" CHECK ("player_affiliations"."ended_at" is null or "player_affiliations"."ended_at" >= "player_affiliations"."started_at")
);
--> statement-breakpoint
CREATE TABLE "player_stewardships" (
	"id" uuid PRIMARY KEY NOT NULL,
	"community_id" uuid NOT NULL,
	"player_id" uuid NOT NULL,
	"grant_reason" text NOT NULL,
	"granted_by" uuid,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uniq_player_stewardships_scope" UNIQUE("community_id","player_id"),
	CONSTRAINT "chk_player_stewardships_reason" CHECK ("player_stewardships"."grant_reason" in ('CREATED', 'BACKFILL_PROVENANCE'))
);
--> statement-breakpoint
ALTER TABLE "players" DROP CONSTRAINT "players_community_id_communities_id_fk";
--> statement-breakpoint
ALTER TABLE "players" ALTER COLUMN "community_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "players" ADD COLUMN "grade_label" text;--> statement-breakpoint
ALTER TABLE "players" ADD COLUMN "grade_scheme" text;--> statement-breakpoint
ALTER TABLE "registrations" ADD COLUMN "player_one_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "registrations" ADD COLUMN "player_two_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "team_members" ADD COLUMN "snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "clubs" ADD CONSTRAINT "clubs_created_by_community_id_communities_id_fk" FOREIGN KEY ("created_by_community_id") REFERENCES "public"."communities"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clubs" ADD CONSTRAINT "clubs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_player_profiles" ADD CONSTRAINT "community_player_profiles_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_player_profiles" ADD CONSTRAINT "community_player_profiles_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_affiliations" ADD CONSTRAINT "player_affiliations_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_affiliations" ADD CONSTRAINT "player_affiliations_club_id_clubs_id_fk" FOREIGN KEY ("club_id") REFERENCES "public"."clubs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_affiliations" ADD CONSTRAINT "player_affiliations_recorded_by_community_id_communities_id_fk" FOREIGN KEY ("recorded_by_community_id") REFERENCES "public"."communities"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_affiliations" ADD CONSTRAINT "player_affiliations_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_stewardships" ADD CONSTRAINT "player_stewardships_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_stewardships" ADD CONSTRAINT "player_stewardships_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_stewardships" ADD CONSTRAINT "player_stewardships_granted_by_users_id_fk" FOREIGN KEY ("granted_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_clubs_name" ON "clubs" USING btree (lower("name"));--> statement-breakpoint
CREATE INDEX "idx_community_player_profiles_player" ON "community_player_profiles" USING btree ("player_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uniq_player_affiliations_current_primary" ON "player_affiliations" USING btree ("player_id") WHERE "player_affiliations"."is_primary" and "player_affiliations"."ended_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "uniq_player_affiliations_current_club" ON "player_affiliations" USING btree ("player_id","club_id") WHERE "player_affiliations"."ended_at" is null;--> statement-breakpoint
CREATE INDEX "idx_player_affiliations_club" ON "player_affiliations" USING btree ("club_id");--> statement-breakpoint
CREATE INDEX "idx_player_stewardships_player" ON "player_stewardships" USING btree ("player_id");--> statement-breakpoint
ALTER TABLE "players" ADD CONSTRAINT "players_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_registrations_player_one" ON "registrations" USING btree ("player_one_id");--> statement-breakpoint
CREATE INDEX "idx_registrations_player_two" ON "registrations" USING btree ("player_two_id");--> statement-breakpoint
ALTER TABLE "registrations" ADD CONSTRAINT "chk_registrations_player_one_snapshot" CHECK ("registrations"."player_one_snapshot" is null or jsonb_typeof("registrations"."player_one_snapshot") = 'object');--> statement-breakpoint
ALTER TABLE "registrations" ADD CONSTRAINT "chk_registrations_player_two_snapshot" CHECK ("registrations"."player_two_snapshot" is null or jsonb_typeof("registrations"."player_two_snapshot") = 'object');--> statement-breakpoint
ALTER TABLE "team_members" ADD CONSTRAINT "chk_team_members_snapshot" CHECK ("team_members"."snapshot" is null or jsonb_typeof("team_members"."snapshot") = 'object');