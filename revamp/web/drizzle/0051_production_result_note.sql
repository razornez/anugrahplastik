ALTER TABLE "production_batches" ADD COLUMN IF NOT EXISTS "result_note" text;
--> statement-breakpoint
ALTER TABLE "production_batches" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now() NOT NULL;
