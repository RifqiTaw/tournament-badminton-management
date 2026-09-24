CREATE TYPE "public"."assignment_method" AS ENUM('RANDOM', 'SEEDED', 'MANUAL', 'REPLACEMENT');--> statement-breakpoint
CREATE TYPE "public"."bracket_section" AS ENUM('MAIN', 'THIRD_PLACE');--> statement-breakpoint
CREATE TYPE "public"."category_status" AS ENUM('DRAFT', 'REGISTRATION', 'DRAW_COMPLETE', 'GROUP_STAGE', 'KNOCKOUT_STAGE', 'COMPLETED');--> statement-breakpoint
CREATE TYPE "public"."court_status" AS ENUM('AVAILABLE', 'IN_USE', 'UNAVAILABLE');--> statement-breakpoint
CREATE TYPE "public"."discipline" AS ENUM('SINGLES', 'DOUBLES');--> statement-breakpoint
CREATE TYPE "public"."group_status" AS ENUM('PENDING', 'IN_PROGRESS', 'COMPLETED');--> statement-breakpoint
CREATE TYPE "public"."match_result_type" AS ENUM('NORMAL', 'WALKOVER', 'RETIREMENT', 'DISQUALIFICATION', 'NO_RESULT');--> statement-breakpoint
CREATE TYPE "public"."match_status" AS ENUM('SCHEDULED', 'READY', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "public"."payment_status" AS ENUM('UNPAID', 'PAID', 'WAIVED');--> statement-breakpoint
CREATE TYPE "public"."qualification_status" AS ENUM('QUALIFIED', 'ELIMINATED', 'UNDECIDED', 'TIE_UNRESOLVED');--> statement-breakpoint
CREATE TYPE "public"."registration_status" AS ENUM('PENDING', 'CONFIRMED', 'WAITLISTED', 'REJECTED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "public"."set_status" AS ENUM('IN_PROGRESS', 'COMPLETED');--> statement-breakpoint
CREATE TYPE "public"."side" AS ENUM('HOME', 'AWAY');--> statement-breakpoint
CREATE TYPE "public"."slot_source_type" AS ENUM('QUALIFIER', 'BYE', 'WINNER_OF', 'LOSER_OF');--> statement-breakpoint
CREATE TYPE "public"."stage_status" AS ENUM('PENDING', 'ACTIVE', 'COMPLETED');--> statement-breakpoint
CREATE TYPE "public"."stage_type" AS ENUM('GROUP', 'KNOCKOUT');--> statement-breakpoint
CREATE TYPE "public"."team_status" AS ENUM('ACTIVE', 'WITHDRAWN', 'DISQUALIFIED');--> statement-breakpoint
CREATE TYPE "public"."tie_break_method" AS ENUM('DRAWN_LOT', 'COMMITTEE_DECISION', 'PLAYOFF_RESULT');--> statement-breakpoint
CREATE TYPE "public"."tournament_format" AS ENUM('GROUP_KNOCKOUT', 'SINGLE_ELIMINATION');--> statement-breakpoint
CREATE TYPE "public"."tournament_status" AS ENUM('DRAFT', 'REGISTRATION_OPEN', 'REGISTRATION_CLOSED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "public"."user_role" AS ENUM('ADMIN', 'SCORER');--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" uuid PRIMARY KEY NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_id" uuid,
	"actor_role" "user_role",
	"action" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"tournament_id" uuid NOT NULL,
	"category_id" uuid,
	"before_state" jsonb,
	"after_state" jsonb,
	"reason" text,
	"request_id" text
);
--> statement-breakpoint
CREATE TABLE "bracket_rounds" (
	"id" uuid PRIMARY KEY NOT NULL,
	"bracket_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"round_number" integer NOT NULL,
	"name" text NOT NULL,
	"section" "bracket_section" NOT NULL,
	"slot_count" integer NOT NULL,
	"has_matches" boolean NOT NULL,
	CONSTRAINT "uniq_bracket_rounds_id_owner" UNIQUE("id","bracket_id","category_id"),
	CONSTRAINT "uniq_bracket_rounds_section_number" UNIQUE("bracket_id","section","round_number"),
	CONSTRAINT "chk_bracket_rounds_number" CHECK ("bracket_rounds"."round_number" >= 1),
	CONSTRAINT "chk_bracket_rounds_slot_count" CHECK ("bracket_rounds"."slot_count" >= 1)
);
--> statement-breakpoint
CREATE TABLE "bracket_slots" (
	"id" uuid PRIMARY KEY NOT NULL,
	"bracket_id" uuid NOT NULL,
	"round_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"structural_key" text NOT NULL,
	"slot_index" integer NOT NULL,
	"team_id" uuid,
	"source_type" "slot_source_type" NOT NULL,
	"source_ref" jsonb,
	"feeds_into_slot_id" uuid,
	"is_bye" boolean DEFAULT false NOT NULL,
	"seed_number" integer,
	CONSTRAINT "uniq_bracket_slots_id_owner" UNIQUE("id","bracket_id","category_id"),
	CONSTRAINT "uniq_bracket_slots_structural_key" UNIQUE("bracket_id","structural_key"),
	CONSTRAINT "uniq_bracket_slots_round_index" UNIQUE("bracket_id","round_id","slot_index"),
	CONSTRAINT "chk_bracket_slots_bye" CHECK (not "bracket_slots"."is_bye" or "bracket_slots"."team_id" is null),
	CONSTRAINT "chk_bracket_slots_index" CHECK ("bracket_slots"."slot_index" >= 1),
	CONSTRAINT "chk_bracket_slots_seed" CHECK ("bracket_slots"."seed_number" is null or "bracket_slots"."seed_number" >= 1)
);
--> statement-breakpoint
CREATE TABLE "brackets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"stage_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"size" integer NOT NULL,
	"round_count" integer NOT NULL,
	"seeding_strategy" text NOT NULL,
	"third_place_match" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uniq_brackets_stage" UNIQUE("stage_id"),
	CONSTRAINT "uniq_brackets_id_category" UNIQUE("id","category_id"),
	CONSTRAINT "chk_brackets_size" CHECK ("brackets"."size" >= 2 and ("brackets"."size" & ("brackets"."size" - 1)) = 0),
	CONSTRAINT "chk_brackets_round_count" CHECK ("brackets"."round_count" >= 1)
);
--> statement-breakpoint
CREATE TABLE "courts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tournament_id" uuid NOT NULL,
	"name" text NOT NULL,
	"display_order" integer DEFAULT 0 NOT NULL,
	"status" "court_status" DEFAULT 'AVAILABLE' NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uniq_courts_tournament_name" UNIQUE("tournament_id","name"),
	CONSTRAINT "uniq_courts_id_tournament" UNIQUE("id","tournament_id")
);
--> statement-breakpoint
CREATE TABLE "group_memberships" (
	"id" uuid PRIMARY KEY NOT NULL,
	"group_id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	"stage_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"assignment_method" "assignment_method" NOT NULL,
	"assigned_at" timestamp with time zone DEFAULT now() NOT NULL,
	"assigned_by" uuid,
	CONSTRAINT "uniq_memberships_group_position" UNIQUE("group_id","position"),
	CONSTRAINT "uniq_memberships_group_team" UNIQUE("group_id","team_id"),
	CONSTRAINT "uniq_memberships_stage_team" UNIQUE("stage_id","team_id"),
	CONSTRAINT "chk_memberships_position" CHECK ("group_memberships"."position" >= 1)
);
--> statement-breakpoint
CREATE TABLE "groups" (
	"id" uuid PRIMARY KEY NOT NULL,
	"stage_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"name" text NOT NULL,
	"display_order" integer NOT NULL,
	"status" "group_status" DEFAULT 'PENDING' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uniq_groups_id_category" UNIQUE("id","category_id"),
	CONSTRAINT "uniq_groups_id_stage_category" UNIQUE("id","stage_id","category_id"),
	CONSTRAINT "uniq_groups_stage_name" UNIQUE("stage_id","name"),
	CONSTRAINT "uniq_groups_stage_order" UNIQUE("stage_id","display_order")
);
--> statement-breakpoint
CREATE TABLE "match_sets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"match_id" uuid NOT NULL,
	"set_number" smallint NOT NULL,
	"home_score" smallint DEFAULT 0 NOT NULL,
	"away_score" smallint DEFAULT 0 NOT NULL,
	"status" "set_status" DEFAULT 'IN_PROGRESS' NOT NULL,
	"winner" "side",
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	CONSTRAINT "uniq_match_sets_number" UNIQUE("match_id","set_number"),
	CONSTRAINT "chk_match_sets_number" CHECK ("match_sets"."set_number" >= 1),
	CONSTRAINT "chk_match_sets_scores" CHECK ("match_sets"."home_score" >= 0 and "match_sets"."away_score" >= 0)
);
--> statement-breakpoint
CREATE TABLE "matches" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tournament_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"stage_id" uuid NOT NULL,
	"group_id" uuid,
	"bracket_id" uuid,
	"bracket_slot_id" uuid,
	"round_number" integer NOT NULL,
	"round_label" text NOT NULL,
	"match_number" integer NOT NULL,
	"home_team_id" uuid,
	"away_team_id" uuid,
	"court_id" uuid,
	"scheduled_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"status" "match_status" DEFAULT 'SCHEDULED' NOT NULL,
	"result_type" "match_result_type",
	"winner_team_id" uuid,
	"walkover_against_team_id" uuid,
	"retired_team_id" uuid,
	"home_sets_won" smallint DEFAULT 0 NOT NULL,
	"away_sets_won" smallint DEFAULT 0 NOT NULL,
	"scoring_rules_snapshot" jsonb NOT NULL,
	"assigned_scorer_id" uuid,
	"revision" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_matches_distinct_teams" CHECK ("matches"."home_team_id" is null or "matches"."away_team_id" is null or "matches"."home_team_id" <> "matches"."away_team_id"),
	CONSTRAINT "chk_matches_winner_competitor" CHECK ("matches"."winner_team_id" is null or ("matches"."home_team_id" is not null and "matches"."away_team_id" is not null and ("matches"."winner_team_id" = "matches"."home_team_id" or "matches"."winner_team_id" = "matches"."away_team_id"))),
	CONSTRAINT "chk_matches_completed_result" CHECK ("matches"."status" <> 'COMPLETED' or "matches"."result_type" is not null),
	CONSTRAINT "chk_matches_completed_winner" CHECK ("matches"."status" <> 'COMPLETED' or "matches"."result_type" = 'NO_RESULT' or "matches"."winner_team_id" is not null),
	CONSTRAINT "chk_matches_walkover_team" CHECK ("matches"."result_type" <> 'WALKOVER' or "matches"."walkover_against_team_id" is not null),
	CONSTRAINT "chk_matches_retired_team" CHECK ("matches"."result_type" not in ('RETIREMENT', 'DISQUALIFICATION') or "matches"."retired_team_id" is not null),
	CONSTRAINT "chk_matches_structure" CHECK (("matches"."group_id" is not null and "matches"."bracket_id" is null and "matches"."bracket_slot_id" is null) or ("matches"."group_id" is null and "matches"."bracket_id" is not null and "matches"."bracket_slot_id" is not null)),
	CONSTRAINT "chk_matches_completed_time" CHECK ("matches"."completed_at" is null or "matches"."started_at" is null or "matches"."completed_at" >= "matches"."started_at"),
	CONSTRAINT "chk_matches_revision" CHECK ("matches"."revision" >= 0),
	CONSTRAINT "chk_matches_round_number" CHECK ("matches"."round_number" >= 1),
	CONSTRAINT "chk_matches_match_number" CHECK ("matches"."match_number" >= 1)
);
--> statement-breakpoint
CREATE TABLE "players" (
	"id" uuid PRIMARY KEY NOT NULL,
	"full_name" text NOT NULL,
	"display_name" text,
	"gender" text,
	"birth_date" date,
	"club" text,
	"city" text,
	"country" text,
	"contact_email" text,
	"contact_phone" text,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_players_gender" CHECK ("players"."gender" is null or "players"."gender" in ('MALE', 'FEMALE', 'OTHER'))
);
--> statement-breakpoint
CREATE TABLE "registrations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"category_id" uuid NOT NULL,
	"status" "registration_status" DEFAULT 'PENDING' NOT NULL,
	"player_one_id" uuid NOT NULL,
	"player_two_id" uuid,
	"team_id" uuid,
	"payment_status" "payment_status" DEFAULT 'UNPAID' NOT NULL,
	"notes" text,
	"submitted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	"decided_by" uuid,
	CONSTRAINT "chk_registrations_players_distinct" CHECK ("registrations"."player_two_id" is null or "registrations"."player_one_id" <> "registrations"."player_two_id"),
	CONSTRAINT "chk_registrations_confirmed_team" CHECK ("registrations"."status" <> 'CONFIRMED' or "registrations"."team_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "scorer_assignments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"tournament_id" uuid NOT NULL,
	"court_id" uuid,
	"category_id" uuid,
	"assigned_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uniq_scorer_assignment_scope" UNIQUE NULLS NOT DISTINCT("user_id","tournament_id","court_id","category_id")
);
--> statement-breakpoint
CREATE TABLE "stages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"category_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"name" text NOT NULL,
	"type" "stage_type" NOT NULL,
	"status" "stage_status" DEFAULT 'PENDING' NOT NULL,
	"config_snapshot" jsonb,
	"activated_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uniq_stages_id_category" UNIQUE("id","category_id"),
	CONSTRAINT "uniq_stages_category_sequence" UNIQUE("category_id","sequence"),
	CONSTRAINT "chk_stages_sequence" CHECK ("stages"."sequence" >= 1),
	CONSTRAINT "chk_stages_snapshot" CHECK ("stages"."status" = 'PENDING' or "stages"."config_snapshot" is not null)
);
--> statement-breakpoint
CREATE TABLE "standings_snapshots" (
	"id" uuid PRIMARY KEY NOT NULL,
	"group_id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"rank" integer NOT NULL,
	"played" integer DEFAULT 0 NOT NULL,
	"wins" integer DEFAULT 0 NOT NULL,
	"losses" integer DEFAULT 0 NOT NULL,
	"sets_won" integer DEFAULT 0 NOT NULL,
	"sets_lost" integer DEFAULT 0 NOT NULL,
	"points_for" integer DEFAULT 0 NOT NULL,
	"points_against" integer DEFAULT 0 NOT NULL,
	"match_points" integer DEFAULT 0 NOT NULL,
	"walkovers_against" integer DEFAULT 0 NOT NULL,
	"is_tied" boolean DEFAULT false NOT NULL,
	"tie_group_id" text,
	"qualification_status" "qualification_status" NOT NULL,
	"computed_at" timestamp with time zone NOT NULL,
	"config_version" integer NOT NULL,
	"source_revision" bigint NOT NULL,
	CONSTRAINT "uniq_standings_group_team" UNIQUE("group_id","team_id"),
	CONSTRAINT "chk_standings_rank" CHECK ("standings_snapshots"."rank" >= 1),
	CONSTRAINT "chk_standings_record" CHECK ("standings_snapshots"."wins" + "standings_snapshots"."losses" = "standings_snapshots"."played"),
	CONSTRAINT "chk_standings_walkovers" CHECK ("standings_snapshots"."walkovers_against" >= 0)
);
--> statement-breakpoint
CREATE TABLE "team_members" (
	"id" uuid PRIMARY KEY NOT NULL,
	"team_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"player_id" uuid NOT NULL,
	"position" smallint NOT NULL,
	CONSTRAINT "uniq_team_members_position" UNIQUE("team_id","position"),
	CONSTRAINT "uniq_team_members_player" UNIQUE("team_id","player_id"),
	CONSTRAINT "uniq_team_members_category_player" UNIQUE("category_id","player_id"),
	CONSTRAINT "chk_team_members_position" CHECK ("team_members"."position" in (1, 2))
);
--> statement-breakpoint
CREATE TABLE "teams" (
	"id" uuid PRIMARY KEY NOT NULL,
	"category_id" uuid NOT NULL,
	"display_name" text NOT NULL,
	"seed" integer,
	"status" "team_status" DEFAULT 'ACTIVE' NOT NULL,
	"club_name" text,
	"withdrawn_at" timestamp with time zone,
	"withdrawal_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uniq_teams_id_category" UNIQUE("id","category_id"),
	CONSTRAINT "chk_teams_seed" CHECK ("teams"."seed" is null or "teams"."seed" >= 1),
	CONSTRAINT "chk_teams_withdrawn_at" CHECK ("teams"."status" <> 'WITHDRAWN' or "teams"."withdrawn_at" is not null)
);
--> statement-breakpoint
CREATE TABLE "tie_break_decisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"group_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"tie_group_id" text NOT NULL,
	"ordered_team_ids" uuid[] NOT NULL,
	"method" "tie_break_method" NOT NULL,
	"reason" text NOT NULL,
	"decided_by" uuid NOT NULL,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "chk_tie_break_team_count" CHECK (cardinality("tie_break_decisions"."ordered_team_ids") >= 2)
);
--> statement-breakpoint
CREATE TABLE "tournament_categories" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tournament_id" uuid NOT NULL,
	"name" text NOT NULL,
	"code" text NOT NULL,
	"discipline" "discipline" NOT NULL,
	"format" "tournament_format" NOT NULL,
	"status" "category_status" DEFAULT 'DRAFT' NOT NULL,
	"min_teams" integer DEFAULT 2 NOT NULL,
	"max_teams" integer,
	"display_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uniq_categories_tournament_code" UNIQUE("tournament_id","code"),
	CONSTRAINT "uniq_categories_id_tournament" UNIQUE("id","tournament_id"),
	CONSTRAINT "chk_categories_min_teams" CHECK ("tournament_categories"."min_teams" >= 2),
	CONSTRAINT "chk_categories_max_teams" CHECK ("tournament_categories"."max_teams" is null or "tournament_categories"."max_teams" >= "tournament_categories"."min_teams")
);
--> statement-breakpoint
CREATE TABLE "tournament_configurations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tournament_id" uuid NOT NULL,
	"category_id" uuid,
	"version" integer NOT NULL,
	"is_current" boolean DEFAULT true NOT NULL,
	"format" "tournament_format" NOT NULL,
	"group_stage" jsonb NOT NULL,
	"qualification" jsonb NOT NULL,
	"knockout" jsonb NOT NULL,
	"scoring" jsonb NOT NULL,
	"standings" jsonb NOT NULL,
	"draw" jsonb NOT NULL,
	"locked_at" timestamp with time zone,
	"superseded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_configurations_version" CHECK ("tournament_configurations"."version" >= 1),
	CONSTRAINT "chk_configurations_current_state" CHECK (("tournament_configurations"."is_current" and "tournament_configurations"."superseded_at" is null) or (not "tournament_configurations"."is_current" and "tournament_configurations"."superseded_at" is not null)),
	CONSTRAINT "chk_configurations_group_stage_json" CHECK (jsonb_typeof("tournament_configurations"."group_stage") = 'object'),
	CONSTRAINT "chk_configurations_qualification_json" CHECK (jsonb_typeof("tournament_configurations"."qualification") = 'object'),
	CONSTRAINT "chk_configurations_knockout_json" CHECK (jsonb_typeof("tournament_configurations"."knockout") = 'object'),
	CONSTRAINT "chk_configurations_scoring_json" CHECK (jsonb_typeof("tournament_configurations"."scoring") = 'object'),
	CONSTRAINT "chk_configurations_standings_json" CHECK (jsonb_typeof("tournament_configurations"."standings") = 'object'),
	CONSTRAINT "chk_configurations_draw_json" CHECK (jsonb_typeof("tournament_configurations"."draw") = 'object')
);
--> statement-breakpoint
CREATE TABLE "tournaments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"status" "tournament_status" DEFAULT 'DRAFT' NOT NULL,
	"start_date" date,
	"end_date" date,
	"venue" text,
	"organizer_name" text,
	"timezone" text DEFAULT 'Asia/Jakarta' NOT NULL,
	"draw_seed" bigint NOT NULL,
	"published_at" timestamp with time zone,
	"has_been_reopened" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uniq_tournaments_slug" UNIQUE("slug"),
	CONSTRAINT "chk_tournament_dates" CHECK ("tournaments"."end_date" is null or "tournaments"."start_date" is null or "tournaments"."end_date" >= "tournaments"."start_date")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"password_hash" text NOT NULL,
	"full_name" text NOT NULL,
	"role" "user_role" NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"last_login_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_tournament_id_tournaments_id_fk" FOREIGN KEY ("tournament_id") REFERENCES "public"."tournaments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "fk_audit_category_tournament" FOREIGN KEY ("category_id","tournament_id") REFERENCES "public"."tournament_categories"("id","tournament_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bracket_rounds" ADD CONSTRAINT "fk_bracket_rounds_bracket_category" FOREIGN KEY ("bracket_id","category_id") REFERENCES "public"."brackets"("id","category_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bracket_slots" ADD CONSTRAINT "bracket_slots_feeds_into_slot_id_bracket_slots_id_fk" FOREIGN KEY ("feeds_into_slot_id") REFERENCES "public"."bracket_slots"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bracket_slots" ADD CONSTRAINT "fk_bracket_slots_feed_owner" FOREIGN KEY ("feeds_into_slot_id","bracket_id","category_id") REFERENCES "public"."bracket_slots"("id","bracket_id","category_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bracket_slots" ADD CONSTRAINT "fk_bracket_slots_round_owner" FOREIGN KEY ("round_id","bracket_id","category_id") REFERENCES "public"."bracket_rounds"("id","bracket_id","category_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bracket_slots" ADD CONSTRAINT "fk_bracket_slots_team_category" FOREIGN KEY ("team_id","category_id") REFERENCES "public"."teams"("id","category_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brackets" ADD CONSTRAINT "fk_brackets_stage_category" FOREIGN KEY ("stage_id","category_id") REFERENCES "public"."stages"("id","category_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "courts" ADD CONSTRAINT "courts_tournament_id_tournaments_id_fk" FOREIGN KEY ("tournament_id") REFERENCES "public"."tournaments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_memberships" ADD CONSTRAINT "group_memberships_assigned_by_users_id_fk" FOREIGN KEY ("assigned_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_memberships" ADD CONSTRAINT "fk_memberships_group_owner" FOREIGN KEY ("group_id","stage_id","category_id") REFERENCES "public"."groups"("id","stage_id","category_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_memberships" ADD CONSTRAINT "fk_memberships_team_category" FOREIGN KEY ("team_id","category_id") REFERENCES "public"."teams"("id","category_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "groups" ADD CONSTRAINT "fk_groups_stage_category" FOREIGN KEY ("stage_id","category_id") REFERENCES "public"."stages"("id","category_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "match_sets" ADD CONSTRAINT "match_sets_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_assigned_scorer_id_users_id_fk" FOREIGN KEY ("assigned_scorer_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "fk_matches_category_tournament" FOREIGN KEY ("category_id","tournament_id") REFERENCES "public"."tournament_categories"("id","tournament_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "fk_matches_stage_category" FOREIGN KEY ("stage_id","category_id") REFERENCES "public"."stages"("id","category_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "fk_matches_group_owner" FOREIGN KEY ("group_id","stage_id","category_id") REFERENCES "public"."groups"("id","stage_id","category_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "fk_matches_bracket_slot_owner" FOREIGN KEY ("bracket_slot_id","bracket_id","category_id") REFERENCES "public"."bracket_slots"("id","bracket_id","category_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "fk_matches_court_tournament" FOREIGN KEY ("court_id","tournament_id") REFERENCES "public"."courts"("id","tournament_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "fk_matches_home_team" FOREIGN KEY ("home_team_id","category_id") REFERENCES "public"."teams"("id","category_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "fk_matches_away_team" FOREIGN KEY ("away_team_id","category_id") REFERENCES "public"."teams"("id","category_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "fk_matches_winner_team" FOREIGN KEY ("winner_team_id","category_id") REFERENCES "public"."teams"("id","category_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "fk_matches_walkover_team" FOREIGN KEY ("walkover_against_team_id","category_id") REFERENCES "public"."teams"("id","category_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "fk_matches_retired_team" FOREIGN KEY ("retired_team_id","category_id") REFERENCES "public"."teams"("id","category_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "registrations" ADD CONSTRAINT "registrations_category_id_tournament_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."tournament_categories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "registrations" ADD CONSTRAINT "registrations_player_one_id_players_id_fk" FOREIGN KEY ("player_one_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "registrations" ADD CONSTRAINT "registrations_player_two_id_players_id_fk" FOREIGN KEY ("player_two_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "registrations" ADD CONSTRAINT "registrations_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "registrations" ADD CONSTRAINT "fk_registrations_team_category" FOREIGN KEY ("team_id","category_id") REFERENCES "public"."teams"("id","category_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scorer_assignments" ADD CONSTRAINT "scorer_assignments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scorer_assignments" ADD CONSTRAINT "scorer_assignments_tournament_id_tournaments_id_fk" FOREIGN KEY ("tournament_id") REFERENCES "public"."tournaments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scorer_assignments" ADD CONSTRAINT "fk_assignments_court_tournament" FOREIGN KEY ("court_id","tournament_id") REFERENCES "public"."courts"("id","tournament_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scorer_assignments" ADD CONSTRAINT "fk_assignments_category_tournament" FOREIGN KEY ("category_id","tournament_id") REFERENCES "public"."tournament_categories"("id","tournament_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stages" ADD CONSTRAINT "stages_category_id_tournament_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."tournament_categories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standings_snapshots" ADD CONSTRAINT "fk_standings_group_category" FOREIGN KEY ("group_id","category_id") REFERENCES "public"."groups"("id","category_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standings_snapshots" ADD CONSTRAINT "fk_standings_team_category" FOREIGN KEY ("team_id","category_id") REFERENCES "public"."teams"("id","category_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_members" ADD CONSTRAINT "team_members_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_members" ADD CONSTRAINT "fk_team_members_team_category" FOREIGN KEY ("team_id","category_id") REFERENCES "public"."teams"("id","category_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teams" ADD CONSTRAINT "teams_category_id_tournament_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."tournament_categories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tie_break_decisions" ADD CONSTRAINT "tie_break_decisions_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tie_break_decisions" ADD CONSTRAINT "fk_tie_break_group_category" FOREIGN KEY ("group_id","category_id") REFERENCES "public"."groups"("id","category_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tournament_categories" ADD CONSTRAINT "tournament_categories_tournament_id_tournaments_id_fk" FOREIGN KEY ("tournament_id") REFERENCES "public"."tournaments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tournament_configurations" ADD CONSTRAINT "tournament_configurations_tournament_id_tournaments_id_fk" FOREIGN KEY ("tournament_id") REFERENCES "public"."tournaments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tournament_configurations" ADD CONSTRAINT "fk_configurations_category_owner" FOREIGN KEY ("category_id","tournament_id") REFERENCES "public"."tournament_categories"("id","tournament_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tournaments" ADD CONSTRAINT "tournaments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_audit_tournament_time" ON "audit_log" USING btree ("tournament_id","occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idx_audit_entity" ON "audit_log" USING btree ("entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "idx_slots_bracket_round" ON "bracket_slots" USING btree ("bracket_id","round_id","slot_index");--> statement-breakpoint
CREATE INDEX "idx_slots_feeds_into" ON "bracket_slots" USING btree ("feeds_into_slot_id");--> statement-breakpoint
CREATE INDEX "idx_slots_team" ON "bracket_slots" USING btree ("team_id");--> statement-breakpoint
CREATE INDEX "idx_memberships_team" ON "group_memberships" USING btree ("team_id");--> statement-breakpoint
CREATE INDEX "idx_groups_stage" ON "groups" USING btree ("stage_id");--> statement-breakpoint
CREATE INDEX "idx_match_sets_match" ON "match_sets" USING btree ("match_id","set_number");--> statement-breakpoint
CREATE UNIQUE INDEX "uniq_court_in_progress" ON "matches" USING btree ("court_id") WHERE "matches"."status" = 'IN_PROGRESS' and "matches"."court_id" is not null;--> statement-breakpoint
CREATE INDEX "idx_matches_category_status" ON "matches" USING btree ("category_id","status");--> statement-breakpoint
CREATE INDEX "idx_matches_stage" ON "matches" USING btree ("stage_id");--> statement-breakpoint
CREATE INDEX "idx_matches_group" ON "matches" USING btree ("group_id");--> statement-breakpoint
CREATE INDEX "idx_matches_bracket_slot" ON "matches" USING btree ("bracket_slot_id");--> statement-breakpoint
CREATE INDEX "idx_matches_scheduled" ON "matches" USING btree ("scheduled_at");--> statement-breakpoint
CREATE INDEX "idx_matches_court_scheduled" ON "matches" USING btree ("court_id","scheduled_at");--> statement-breakpoint
CREATE INDEX "idx_matches_scorer" ON "matches" USING btree ("assigned_scorer_id","status");--> statement-breakpoint
CREATE INDEX "idx_matches_home_team" ON "matches" USING btree ("home_team_id");--> statement-breakpoint
CREATE INDEX "idx_matches_away_team" ON "matches" USING btree ("away_team_id");--> statement-breakpoint
CREATE INDEX "idx_matches_live" ON "matches" USING btree ("category_id") WHERE "matches"."status" = 'IN_PROGRESS';--> statement-breakpoint
CREATE INDEX "idx_players_name" ON "players" USING btree (lower("full_name"));--> statement-breakpoint
CREATE INDEX "idx_players_club" ON "players" USING btree ("club");--> statement-breakpoint
CREATE UNIQUE INDEX "uniq_registrations_team" ON "registrations" USING btree ("team_id") WHERE "registrations"."team_id" is not null;--> statement-breakpoint
CREATE INDEX "idx_registrations_category_status" ON "registrations" USING btree ("category_id","status");--> statement-breakpoint
CREATE INDEX "idx_scorer_assignments_user" ON "scorer_assignments" USING btree ("user_id","tournament_id");--> statement-breakpoint
CREATE INDEX "idx_stages_category" ON "stages" USING btree ("category_id","sequence");--> statement-breakpoint
CREATE INDEX "idx_standings_group_rank" ON "standings_snapshots" USING btree ("group_id","rank");--> statement-breakpoint
CREATE INDEX "idx_team_members_player" ON "team_members" USING btree ("player_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uniq_teams_category_seed" ON "teams" USING btree ("category_id","seed") WHERE "teams"."seed" is not null;--> statement-breakpoint
CREATE INDEX "idx_teams_category" ON "teams" USING btree ("category_id");--> statement-breakpoint
CREATE INDEX "idx_teams_category_status" ON "teams" USING btree ("category_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "uniq_tie_break_active" ON "tie_break_decisions" USING btree ("group_id","tie_group_id") WHERE "tie_break_decisions"."is_active";--> statement-breakpoint
CREATE INDEX "idx_categories_tournament" ON "tournament_categories" USING btree ("tournament_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uniq_config_default_version" ON "tournament_configurations" USING btree ("tournament_id","version") WHERE "tournament_configurations"."category_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "uniq_config_category_version" ON "tournament_configurations" USING btree ("category_id","version") WHERE "tournament_configurations"."category_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "uniq_config_current_default" ON "tournament_configurations" USING btree ("tournament_id") WHERE "tournament_configurations"."category_id" is null and "tournament_configurations"."is_current";--> statement-breakpoint
CREATE UNIQUE INDEX "uniq_config_current_category" ON "tournament_configurations" USING btree ("category_id") WHERE "tournament_configurations"."category_id" is not null and "tournament_configurations"."is_current";--> statement-breakpoint
CREATE INDEX "idx_configs_category" ON "tournament_configurations" USING btree ("category_id");--> statement-breakpoint
CREATE INDEX "idx_tournaments_status" ON "tournaments" USING btree ("status");--> statement-breakpoint
CREATE INDEX "idx_tournaments_start_date" ON "tournaments" USING btree ("start_date");--> statement-breakpoint
CREATE UNIQUE INDEX "uniq_users_email_ci" ON "users" USING btree (lower("email"));
--> statement-breakpoint
CREATE FUNCTION prevent_audit_log_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER audit_log_append_only
BEFORE UPDATE OR DELETE ON audit_log
FOR EACH ROW EXECUTE FUNCTION prevent_audit_log_mutation();
