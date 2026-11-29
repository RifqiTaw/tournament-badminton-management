CREATE TABLE "shuttle_payments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tournament_id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	"amount" integer NOT NULL,
	"note" text,
	"recorded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_shuttle_payments_amount" CHECK ("shuttle_payments"."amount" > 0)
);
--> statement-breakpoint
ALTER TABLE "matches" ADD COLUMN "shuttles_used" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "matches" ADD COLUMN "shuttles_verified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "matches" ADD COLUMN "shuttles_verified_by" uuid;--> statement-breakpoint
ALTER TABLE "tournament_categories" ADD COLUMN "shuttle_override" jsonb;--> statement-breakpoint
ALTER TABLE "tournaments" ADD COLUMN "shuttle_rules" jsonb;--> statement-breakpoint
ALTER TABLE "shuttle_payments" ADD CONSTRAINT "shuttle_payments_tournament_id_tournaments_id_fk" FOREIGN KEY ("tournament_id") REFERENCES "public"."tournaments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shuttle_payments" ADD CONSTRAINT "shuttle_payments_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shuttle_payments" ADD CONSTRAINT "shuttle_payments_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_shuttle_payments_tournament" ON "shuttle_payments" USING btree ("tournament_id");--> statement-breakpoint
CREATE INDEX "idx_shuttle_payments_team" ON "shuttle_payments" USING btree ("team_id");--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_shuttles_verified_by_users_id_fk" FOREIGN KEY ("shuttles_verified_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "chk_matches_shuttles_used" CHECK ("matches"."shuttles_used" between 0 and 99);