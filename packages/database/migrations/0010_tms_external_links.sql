CREATE TABLE "external_links" (
	"id" uuid PRIMARY KEY NOT NULL,
	"source" text NOT NULL,
	"entity_type" text NOT NULL,
	"external_id" text NOT NULL,
	"scope_id" uuid,
	"local_id" uuid NOT NULL,
	"last_synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_external_links_source" CHECK ("external_links"."source" in ('TMS')),
	CONSTRAINT "chk_external_links_entity_type" CHECK ("external_links"."entity_type" in ('EVENT', 'CATEGORY', 'REGISTRATION', 'PLAYER', 'CLUB'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "uniq_external_links_scope" ON "external_links" USING btree ("source","entity_type","external_id",coalesce("scope_id", '00000000-0000-0000-0000-000000000000'::uuid));--> statement-breakpoint
CREATE INDEX "idx_external_links_local" ON "external_links" USING btree ("local_id");