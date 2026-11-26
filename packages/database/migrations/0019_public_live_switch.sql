CREATE TYPE "public"."public_live_mode" AS ENUM('NORMAL', 'SLOW', 'PAUSED');--> statement-breakpoint
ALTER TABLE "tournaments" ADD COLUMN "public_live_mode" "public_live_mode" DEFAULT 'NORMAL' NOT NULL;--> statement-breakpoint
ALTER TABLE "tournaments" ADD COLUMN "public_live_until" timestamp with time zone;