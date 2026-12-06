CREATE TABLE "writing_drafts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"identity_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"origin" text NOT NULL,
	"forum_id" text NOT NULL,
	"post_id" text,
	"payload" jsonb NOT NULL,
	"call_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"published_post_id" text,
	CONSTRAINT "writing_drafts_kind" CHECK ("writing_drafts"."kind" in ('create', 'update')),
	CONSTRAINT "writing_drafts_origin" CHECK ("writing_drafts"."origin" in ('portal', 'draft'))
);
--> statement-breakpoint
ALTER TABLE "writing_drafts" ADD CONSTRAINT "writing_drafts_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "writing_drafts" ADD CONSTRAINT "writing_drafts_call_id_ai_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."ai_calls"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "writing_drafts_expires" ON "writing_drafts" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "writing_drafts_identity" ON "writing_drafts" USING btree ("identity_id");