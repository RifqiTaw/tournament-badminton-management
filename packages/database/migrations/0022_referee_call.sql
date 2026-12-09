ALTER TABLE "courts" ADD COLUMN "referee_called_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "courts" ADD COLUMN "referee_call_reason" text;