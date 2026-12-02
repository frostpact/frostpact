CREATE TABLE "alliances" (
	"id" serial PRIMARY KEY NOT NULL,
	"tag" text NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"kid" integer NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "alliances_tag_unique" UNIQUE("tag")
);
--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"actor_id" text NOT NULL,
	"action" text NOT NULL,
	"target" text NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "donations_panel" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"monthly_costs" text DEFAULT '' NOT NULL,
	"links" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "jobs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"run_at" timestamp with time zone NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 3 NOT NULL,
	"last_error" text,
	"locked_at" timestamp with time zone,
	"done_at" timestamp with time zone,
	"failed" boolean DEFAULT false NOT NULL,
	"dedupe_key" text
);
--> statement-breakpoint
CREATE TABLE "managed_objects" (
	"id" serial PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"key" text NOT NULL,
	"alliance_id" integer,
	"discord_id" text NOT NULL,
	"channel_id" text,
	CONSTRAINT "managed_objects_ref" UNIQUE NULLS NOT DISTINCT("kind","key","alliance_id")
);
--> statement-breakpoint
CREATE TABLE "temp_channels" (
	"channel_id" text PRIMARY KEY NOT NULL,
	"alliance_id" integer,
	"created_by" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"warned" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
ALTER TABLE "managed_objects" ADD CONSTRAINT "managed_objects_alliance_id_alliances_id_fk" FOREIGN KEY ("alliance_id") REFERENCES "public"."alliances"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "temp_channels" ADD CONSTRAINT "temp_channels_alliance_id_alliances_id_fk" FOREIGN KEY ("alliance_id") REFERENCES "public"."alliances"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "jobs_dedupe_pending" ON "jobs" USING btree ("dedupe_key") WHERE done_at is null;--> statement-breakpoint
CREATE INDEX "jobs_due" ON "jobs" USING btree ("run_at") WHERE done_at is null;