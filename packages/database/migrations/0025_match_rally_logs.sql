CREATE TABLE "match_rally_logs" (
	"match_id" uuid NOT NULL,
	"set_number" smallint NOT NULL,
	"rallies" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "match_rally_logs_pkey" PRIMARY KEY("match_id","set_number")
);
--> statement-breakpoint
ALTER TABLE "match_rally_logs" ADD CONSTRAINT "match_rally_logs_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;