CREATE TABLE "event_occurrences" (
	"id" serial PRIMARY KEY NOT NULL,
	"event_id" integer NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"message_id" text,
	"reminder_message_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"status" text DEFAULT 'scheduled' NOT NULL,
	CONSTRAINT "event_occurrences_start" UNIQUE("event_id","starts_at")
);
--> statement-breakpoint
CREATE TABLE "event_rsvps" (
	"occurrence_id" integer NOT NULL,
	"discord_user_id" text NOT NULL,
	"option" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_rsvps_occurrence_id_discord_user_id_pk" PRIMARY KEY("occurrence_id","discord_user_id")
);
--> statement-breakpoint
CREATE TABLE "events" (
	"id" serial PRIMARY KEY NOT NULL,
	"alliance_id" integer,
	"preset_key" text,
	"name" text NOT NULL,
	"emoji" text DEFAULT '📅' NOT NULL,
	"recurrence_kind" text NOT NULL,
	"anchor_at" timestamp with time zone NOT NULL,
	"interval_days" integer,
	"weekdays" integer[],
	"duration_minutes" integer NOT NULL,
	"reminder_offsets_min" integer[] NOT NULL,
	"post_ahead_hours" integer DEFAULT 24 NOT NULL,
	"mention_role" boolean NOT NULL,
	"rsvp_options" text[],
	"channel_id" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "interaction_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"discord_user_id" text NOT NULL,
	"kind" text NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "event_occurrences" ADD CONSTRAINT "event_occurrences_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_rsvps" ADD CONSTRAINT "event_rsvps_occurrence_id_event_occurrences_id_fk" FOREIGN KEY ("occurrence_id") REFERENCES "public"."event_occurrences"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_alliance_id_alliances_id_fk" FOREIGN KEY ("alliance_id") REFERENCES "public"."alliances"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "interaction_sessions_expiry" ON "interaction_sessions" USING btree ("expires_at");