CREATE TABLE "event_attendance" (
	"occurrence_id" integer NOT NULL,
	"discord_user_id" text NOT NULL,
	"present" boolean NOT NULL,
	"marked_by" text NOT NULL,
	"marked_at" timestamp with time zone NOT NULL,
	CONSTRAINT "event_attendance_occurrence_id_discord_user_id_pk" PRIMARY KEY("occurrence_id","discord_user_id")
);
--> statement-breakpoint
ALTER TABLE "event_occurrences" ADD COLUMN "rsvp_options" text[];--> statement-breakpoint
ALTER TABLE "event_attendance" ADD CONSTRAINT "event_attendance_occurrence_id_event_occurrences_id_fk" FOREIGN KEY ("occurrence_id") REFERENCES "public"."event_occurrences"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_attendance" ADD CONSTRAINT "event_attendance_discord_user_id_members_discord_user_id_fk" FOREIGN KEY ("discord_user_id") REFERENCES "public"."members"("discord_user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "event_attendance_member" ON "event_attendance" USING btree ("discord_user_id");--> statement-breakpoint
-- Spec admin-panel §8.2: an announcement already posted keeps the answers it shows (the event's ones, never edited so far).
UPDATE "event_occurrences" SET "rsvp_options" = coalesce("events"."rsvp_options", '{}') FROM "events" WHERE "events"."id" = "event_occurrences"."event_id" AND "event_occurrences"."message_id" IS NOT NULL;
