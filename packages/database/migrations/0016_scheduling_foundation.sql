CREATE TYPE "public"."schedule_run_status" AS ENUM('DRAFT', 'APPLIED', 'DISCARDED');--> statement-breakpoint
CREATE TABLE "court_unavailability" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tournament_id" uuid NOT NULL,
	"court_id" uuid NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"reason" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_court_unavailability_window" CHECK ("court_unavailability"."ends_at" > "court_unavailability"."starts_at"),
	CONSTRAINT "chk_court_unavailability_reason" CHECK (length("court_unavailability"."reason") between 1 and 200)
);
--> statement-breakpoint
CREATE TABLE "schedule_run_assignments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"tournament_id" uuid NOT NULL,
	"match_id" uuid NOT NULL,
	"court_id" uuid,
	"scheduled_at" timestamp with time zone,
	"planned_duration_minutes" integer,
	"locked" boolean DEFAULT false NOT NULL,
	CONSTRAINT "uniq_run_assignments_match" UNIQUE("run_id","match_id"),
	CONSTRAINT "chk_run_assignments_booking" CHECK (("schedule_run_assignments"."court_id" is null and "schedule_run_assignments"."scheduled_at" is null and "schedule_run_assignments"."planned_duration_minutes" is null) or ("schedule_run_assignments"."court_id" is not null and "schedule_run_assignments"."scheduled_at" is not null and "schedule_run_assignments"."planned_duration_minutes" > 0))
);
--> statement-breakpoint
CREATE TABLE "schedule_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tournament_id" uuid NOT NULL,
	"status" "schedule_run_status" DEFAULT 'DRAFT' NOT NULL,
	"solver" text NOT NULL,
	"seed" bigint,
	"parameters" jsonb NOT NULL,
	"input_hash" text NOT NULL,
	"base_schedule_revision" integer NOT NULL,
	"metrics" jsonb NOT NULL,
	"violations" jsonb NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"applied_at" timestamp with time zone,
	"applied_by" uuid,
	"discarded_at" timestamp with time zone,
	CONSTRAINT "uniq_schedule_runs_id_tournament" UNIQUE("id","tournament_id"),
	CONSTRAINT "chk_schedule_runs_applied" CHECK (("schedule_runs"."status" = 'APPLIED') = ("schedule_runs"."applied_at" is not null)),
	CONSTRAINT "chk_schedule_runs_discarded" CHECK (("schedule_runs"."status" = 'DISCARDED') = ("schedule_runs"."discarded_at" is not null)),
	CONSTRAINT "chk_schedule_runs_revision" CHECK ("schedule_runs"."base_schedule_revision" >= 0),
	CONSTRAINT "chk_schedule_runs_documents" CHECK (jsonb_typeof("schedule_runs"."parameters") = 'object' and jsonb_typeof("schedule_runs"."metrics") = 'object' and jsonb_typeof("schedule_runs"."violations") = 'array')
);
--> statement-breakpoint
CREATE TABLE "tournament_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tournament_id" uuid NOT NULL,
	"label" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_tournament_sessions_window" CHECK ("tournament_sessions"."ends_at" > "tournament_sessions"."starts_at"),
	CONSTRAINT "chk_tournament_sessions_label" CHECK (length("tournament_sessions"."label") between 1 and 100)
);
--> statement-breakpoint
ALTER TABLE "matches" ADD COLUMN "planned_duration_minutes" integer;--> statement-breakpoint
ALTER TABLE "matches" ADD COLUMN "schedule_locked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "matches" ADD COLUMN "schedule_locked_by" uuid;--> statement-breakpoint
ALTER TABLE "tournament_categories" ADD COLUMN "match_duration_minutes" integer;--> statement-breakpoint
-- Existing tournaments were scheduled with no rest rule: they keep 0 until an organiser
-- opts in. Only tournaments created from now on start at 20 minutes.
ALTER TABLE "tournaments" ADD COLUMN "min_rest_minutes" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "tournaments" ALTER COLUMN "min_rest_minutes" SET DEFAULT 20;--> statement-breakpoint
ALTER TABLE "tournaments" ADD COLUMN "schedule_buffer_minutes" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "tournaments" ADD COLUMN "schedule_revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "uniq_matches_id_tournament" UNIQUE("id","tournament_id");--> statement-breakpoint
ALTER TABLE "court_unavailability" ADD CONSTRAINT "court_unavailability_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "court_unavailability" ADD CONSTRAINT "fk_court_unavailability_court_tournament" FOREIGN KEY ("court_id","tournament_id") REFERENCES "public"."courts"("id","tournament_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_run_assignments" ADD CONSTRAINT "fk_run_assignments_run_tournament" FOREIGN KEY ("run_id","tournament_id") REFERENCES "public"."schedule_runs"("id","tournament_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_run_assignments" ADD CONSTRAINT "fk_run_assignments_match_tournament" FOREIGN KEY ("match_id","tournament_id") REFERENCES "public"."matches"("id","tournament_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_run_assignments" ADD CONSTRAINT "fk_run_assignments_court_tournament" FOREIGN KEY ("court_id","tournament_id") REFERENCES "public"."courts"("id","tournament_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_runs" ADD CONSTRAINT "schedule_runs_tournament_id_tournaments_id_fk" FOREIGN KEY ("tournament_id") REFERENCES "public"."tournaments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_runs" ADD CONSTRAINT "schedule_runs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_runs" ADD CONSTRAINT "schedule_runs_applied_by_users_id_fk" FOREIGN KEY ("applied_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tournament_sessions" ADD CONSTRAINT "tournament_sessions_tournament_id_tournaments_id_fk" FOREIGN KEY ("tournament_id") REFERENCES "public"."tournaments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_court_unavailability_court" ON "court_unavailability" USING btree ("court_id","starts_at");--> statement-breakpoint
CREATE INDEX "idx_court_unavailability_tournament" ON "court_unavailability" USING btree ("tournament_id");--> statement-breakpoint
CREATE INDEX "idx_run_assignments_match" ON "schedule_run_assignments" USING btree ("match_id");--> statement-breakpoint
CREATE INDEX "idx_schedule_runs_tournament" ON "schedule_runs" USING btree ("tournament_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_tournament_sessions_tournament" ON "tournament_sessions" USING btree ("tournament_id","starts_at");--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_schedule_locked_by_users_id_fk" FOREIGN KEY ("schedule_locked_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "chk_matches_planned_duration" CHECK ("matches"."planned_duration_minutes" is null or "matches"."planned_duration_minutes" > 0);--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "chk_matches_schedule_lock" CHECK ("matches"."schedule_locked_by" is null or "matches"."schedule_locked_at" is not null);--> statement-breakpoint
ALTER TABLE "tournament_categories" ADD CONSTRAINT "chk_categories_match_duration" CHECK ("tournament_categories"."match_duration_minutes" is null or ("tournament_categories"."match_duration_minutes" >= 5 and "tournament_categories"."match_duration_minutes" <= 240));--> statement-breakpoint
ALTER TABLE "tournaments" ADD CONSTRAINT "chk_tournaments_min_rest" CHECK ("tournaments"."min_rest_minutes" >= 0 and "tournaments"."min_rest_minutes" <= 600);--> statement-breakpoint
ALTER TABLE "tournaments" ADD CONSTRAINT "chk_tournaments_schedule_buffer" CHECK ("tournaments"."schedule_buffer_minutes" >= 0 and "tournaments"."schedule_buffer_minutes" <= 600);--> statement-breakpoint
ALTER TABLE "tournaments" ADD CONSTRAINT "chk_tournaments_schedule_revision" CHECK ("tournaments"."schedule_revision" >= 0);--> statement-breakpoint
-- Hand-written (Drizzle does not model triggers). A schedule run is decided once:
-- DRAFT -> APPLIED or DRAFT -> DISCARDED. After that the run and its assignments are a
-- record and never change. `EXECUTE PROCEDURE` keeps this PostgreSQL 10 compatible.
CREATE FUNCTION guard_schedule_run() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'DRAFT' THEN
    RAISE EXCEPTION 'A % schedule run is immutable', OLD.status USING ERRCODE = '23514';
  END IF;
  IF NEW.id <> OLD.id OR NEW.tournament_id <> OLD.tournament_id OR NEW.solver <> OLD.solver
    OR NEW.seed IS DISTINCT FROM OLD.seed OR NEW.parameters <> OLD.parameters OR NEW.input_hash <> OLD.input_hash
    OR NEW.base_schedule_revision <> OLD.base_schedule_revision THEN
    RAISE EXCEPTION 'A schedule run keeps the inputs it was planned from' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER guard_schedule_run BEFORE UPDATE ON schedule_runs FOR EACH ROW EXECUTE PROCEDURE guard_schedule_run();
--> statement-breakpoint
CREATE FUNCTION guard_schedule_run_assignment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM schedule_runs r WHERE r.id = NEW.run_id AND r.status = 'DRAFT' FOR SHARE OF r;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Assignments can only be written to a DRAFT schedule run' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER guard_schedule_run_assignment BEFORE INSERT OR UPDATE ON schedule_run_assignments FOR EACH ROW EXECUTE PROCEDURE guard_schedule_run_assignment();
--> statement-breakpoint
-- A decided run (and its assignments) cannot be deleted on its own; it still goes when
-- its tournament (or match) is deleted, because those deletes arrive through foreign-key
-- cascades, which run inside a trigger (pg_trigger_depth() > 1 here).
CREATE FUNCTION guard_schedule_run_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF pg_trigger_depth() = 1 AND OLD.status <> 'DRAFT' THEN
    RAISE EXCEPTION 'A decided schedule run is a record and cannot be deleted' USING ERRCODE = '23514';
  END IF;
  RETURN OLD;
END $$;
--> statement-breakpoint
CREATE TRIGGER guard_schedule_run_delete BEFORE DELETE ON schedule_runs FOR EACH ROW EXECUTE PROCEDURE guard_schedule_run_delete();
--> statement-breakpoint
CREATE FUNCTION guard_schedule_run_assignment_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF pg_trigger_depth() = 1 AND EXISTS (SELECT 1 FROM schedule_runs r WHERE r.id = OLD.run_id AND r.status <> 'DRAFT') THEN
    RAISE EXCEPTION 'A decided schedule run is a record and cannot be deleted' USING ERRCODE = '23514';
  END IF;
  RETURN OLD;
END $$;
--> statement-breakpoint
CREATE TRIGGER guard_schedule_run_assignment_delete BEFORE DELETE ON schedule_run_assignments FOR EACH ROW EXECUTE PROCEDURE guard_schedule_run_assignment_delete();
