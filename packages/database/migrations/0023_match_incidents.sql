CREATE TYPE "public"."match_incident_kind" AS ENUM('WARNING', 'FAULT', 'DISQUALIFICATION', 'INJURY', 'SUSPENSION', 'RESUME');--> statement-breakpoint
CREATE TABLE "match_incidents" (
	"id" uuid PRIMARY KEY NOT NULL,
	"match_id" uuid NOT NULL,
	"kind" "match_incident_kind" NOT NULL,
	"side" "side",
	"player_name" text,
	"set_number" smallint,
	"home_score" smallint NOT NULL,
	"away_score" smallint NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"recorded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "match_incidents" ADD CONSTRAINT "match_incidents_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "match_incidents" ADD CONSTRAINT "match_incidents_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_match_incidents_match" ON "match_incidents" USING btree ("match_id","created_at");