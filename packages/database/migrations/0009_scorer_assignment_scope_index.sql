-- Replaces a UNIQUE NULLS NOT DISTINCT constraint (PostgreSQL 15+) with an equivalent expression
-- index that older servers accept. 0000 no longer creates the constraint, so databases migrated
-- from scratch don't have it; databases migrated before this change do — hence IF EXISTS.
ALTER TABLE "scorer_assignments" DROP CONSTRAINT IF EXISTS "uniq_scorer_assignment_scope";--> statement-breakpoint
CREATE UNIQUE INDEX "uniq_scorer_assignment_scope" ON "scorer_assignments" USING btree ("user_id","tournament_id",coalesce("court_id", '00000000-0000-0000-0000-000000000000'::uuid),coalesce("category_id", '00000000-0000-0000-0000-000000000000'::uuid));
