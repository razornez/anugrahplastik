ALTER TABLE "document_template_versions" ADD COLUMN IF NOT EXISTS "html_source" text;
--> statement-breakpoint
ALTER TABLE "document_template_versions" ADD COLUMN IF NOT EXISTS "html_custom" boolean DEFAULT false NOT NULL;
