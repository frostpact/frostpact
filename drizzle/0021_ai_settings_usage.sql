CREATE TABLE "ai_calls" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"feature" text NOT NULL,
	"model" text NOT NULL,
	"served_model" text,
	"effort" text NOT NULL,
	"identity_id" uuid,
	"outcome" text NOT NULL,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"cache_read_tokens" integer DEFAULT 0 NOT NULL,
	"cache_write_tokens" integer DEFAULT 0 NOT NULL,
	"cost_usd" numeric(12, 6) DEFAULT 0 NOT NULL,
	"duration_ms" integer,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "ai_calls_feature" CHECK ("ai_calls"."feature" in ('translate', 'writing')),
	CONSTRAINT "ai_calls_outcome" CHECK ("ai_calls"."outcome" in ('ok', 'refused', 'fallback', 'truncated', 'invalid', 'budget', 'rate_limited', 'error'))
);
--> statement-breakpoint
CREATE TABLE "ai_settings" (
	"feature" text PRIMARY KEY NOT NULL,
	"model" text,
	"effort" text,
	"monthly_budget_usd" numeric(12, 6),
	"user_limit_per_hour" integer,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_settings_feature" CHECK ("ai_settings"."feature" in ('translate', 'writing'))
);
--> statement-breakpoint
-- By hand, two edits. drizzle-kit cannot name the primary key of a column (the 0006 made "month" one) and adds the
-- new key before the column. The column is also added with a default, which drizzle-kit leaves out, because the rows of
-- before need the feature 'translate': the default goes at once, so a writer must name its feature.
ALTER TABLE "ai_usage" ADD COLUMN "feature" text DEFAULT 'translate' NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_usage" ALTER COLUMN "feature" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "ai_usage" DROP CONSTRAINT "ai_usage_pkey";--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_month_feature_pk" PRIMARY KEY("month","feature");--> statement-breakpoint
ALTER TABLE "ai_calls" ADD CONSTRAINT "ai_calls_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_settings" ADD CONSTRAINT "ai_settings_updated_by_identities_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_calls_at" ON "ai_calls" USING btree ("at");--> statement-breakpoint
CREATE INDEX "ai_calls_feature_at" ON "ai_calls" USING btree ("feature","at");--> statement-breakpoint
CREATE INDEX "ai_calls_identity" ON "ai_calls" USING btree ("identity_id");--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_feature" CHECK ("ai_usage"."feature" in ('translate', 'writing'));