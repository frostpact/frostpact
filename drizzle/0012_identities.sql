CREATE TABLE "identities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"discord_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"erased_at" timestamp with time zone,
	CONSTRAINT "identities_discord_user_id_unique" UNIQUE("discord_user_id")
);
--> statement-breakpoint
INSERT INTO "identities" ("discord_user_id")
SELECT DISTINCT "v" FROM (
	SELECT "discord_user_id" AS "v" FROM "members"
	UNION ALL SELECT "approved_by" FROM "members"
	UNION ALL SELECT "discord_user_id" FROM "player_accounts"
	UNION ALL SELECT "created_by" FROM "events"
	UNION ALL SELECT "discord_user_id" FROM "event_rsvps"
	UNION ALL SELECT "discord_user_id" FROM "event_attendance"
	UNION ALL SELECT "marked_by" FROM "event_attendance"
	UNION ALL SELECT "author_id" FROM "tickets"
	UNION ALL SELECT "claimed_by" FROM "tickets"
	UNION ALL SELECT "closed_by" FROM "tickets"
	UNION ALL SELECT "author_id" FROM "suggestions"
	UNION ALL SELECT "discord_user_id" FROM "suggestion_votes"
	UNION ALL SELECT "added_by" FROM "gift_codes"
	UNION ALL SELECT "author_id" FROM "translations"
	UNION ALL SELECT "user_id" FROM "translation_requests"
	UNION ALL SELECT "created_by" FROM "temp_channels"
	UNION ALL SELECT "updated_by" FROM "donations_panel"
	UNION ALL SELECT "actor_id" FROM "audit_log"
) AS "ids" WHERE "v" IS NOT NULL AND "v" <> 'system';
--> statement-breakpoint
ALTER TABLE "player_accounts" DROP CONSTRAINT "player_accounts_discord_user_id_members_discord_user_id_fk";--> statement-breakpoint
ALTER TABLE "event_attendance" DROP CONSTRAINT "event_attendance_discord_user_id_members_discord_user_id_fk";--> statement-breakpoint
ALTER TABLE "event_rsvps" DROP CONSTRAINT "event_rsvps_occurrence_id_discord_user_id_pk";--> statement-breakpoint
ALTER TABLE "event_attendance" DROP CONSTRAINT "event_attendance_occurrence_id_discord_user_id_pk";--> statement-breakpoint
ALTER TABLE "suggestion_votes" DROP CONSTRAINT "suggestion_votes_suggestion_id_discord_user_id_pk";--> statement-breakpoint
DROP INDEX "player_accounts_one_main";--> statement-breakpoint
DROP INDEX "player_accounts_owner";--> statement-breakpoint
DROP INDEX "event_attendance_member";--> statement-breakpoint
DROP INDEX "tickets_one_open_per_type";--> statement-breakpoint
DROP INDEX "suggestions_author_created";--> statement-breakpoint
DROP INDEX "suggestion_votes_user";--> statement-breakpoint
DROP INDEX "translations_author";--> statement-breakpoint
DROP INDEX "translation_requests_user_at";--> statement-breakpoint
ALTER TABLE "members" DROP CONSTRAINT "members_pkey";--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "identity_id" uuid;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "approved_by_id" uuid;--> statement-breakpoint
UPDATE "members" t SET "identity_id" = i."id" FROM "identities" i WHERE i."discord_user_id" = t."discord_user_id";--> statement-breakpoint
UPDATE "members" t SET "approved_by_id" = i."id" FROM "identities" i WHERE i."discord_user_id" = t."approved_by";--> statement-breakpoint
ALTER TABLE "members" DROP COLUMN "discord_user_id";--> statement-breakpoint
ALTER TABLE "members" DROP COLUMN "approved_by";--> statement-breakpoint
ALTER TABLE "members" RENAME COLUMN "approved_by_id" TO "approved_by";--> statement-breakpoint
ALTER TABLE "members" ALTER COLUMN "identity_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "members" ADD PRIMARY KEY ("identity_id");--> statement-breakpoint
ALTER TABLE "player_accounts" ADD COLUMN "identity_id" uuid;--> statement-breakpoint
UPDATE "player_accounts" t SET "identity_id" = i."id" FROM "identities" i WHERE i."discord_user_id" = t."discord_user_id";--> statement-breakpoint
ALTER TABLE "player_accounts" DROP COLUMN "discord_user_id";--> statement-breakpoint
ALTER TABLE "player_accounts" ALTER COLUMN "identity_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "created_by_id" uuid;--> statement-breakpoint
UPDATE "events" t SET "created_by_id" = i."id" FROM "identities" i WHERE i."discord_user_id" = t."created_by";--> statement-breakpoint
ALTER TABLE "events" DROP COLUMN "created_by";--> statement-breakpoint
ALTER TABLE "events" RENAME COLUMN "created_by_id" TO "created_by";--> statement-breakpoint
ALTER TABLE "events" ALTER COLUMN "created_by" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "event_rsvps" ADD COLUMN "identity_id" uuid;--> statement-breakpoint
UPDATE "event_rsvps" t SET "identity_id" = i."id" FROM "identities" i WHERE i."discord_user_id" = t."discord_user_id";--> statement-breakpoint
ALTER TABLE "event_rsvps" DROP COLUMN "discord_user_id";--> statement-breakpoint
ALTER TABLE "event_rsvps" ALTER COLUMN "identity_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "event_attendance" ADD COLUMN "identity_id" uuid;--> statement-breakpoint
ALTER TABLE "event_attendance" ADD COLUMN "marked_by_id" uuid;--> statement-breakpoint
UPDATE "event_attendance" t SET "identity_id" = i."id" FROM "identities" i WHERE i."discord_user_id" = t."discord_user_id";--> statement-breakpoint
UPDATE "event_attendance" t SET "marked_by_id" = i."id" FROM "identities" i WHERE i."discord_user_id" = t."marked_by";--> statement-breakpoint
ALTER TABLE "event_attendance" DROP COLUMN "discord_user_id";--> statement-breakpoint
ALTER TABLE "event_attendance" DROP COLUMN "marked_by";--> statement-breakpoint
ALTER TABLE "event_attendance" RENAME COLUMN "marked_by_id" TO "marked_by";--> statement-breakpoint
ALTER TABLE "event_attendance" ALTER COLUMN "identity_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "event_attendance" ALTER COLUMN "marked_by" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "author_id_new" uuid;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "claimed_by_new" uuid;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "closed_by_new" uuid;--> statement-breakpoint
UPDATE "tickets" t SET "author_id_new" = i."id" FROM "identities" i WHERE i."discord_user_id" = t."author_id";--> statement-breakpoint
UPDATE "tickets" t SET "claimed_by_new" = i."id" FROM "identities" i WHERE i."discord_user_id" = t."claimed_by";--> statement-breakpoint
UPDATE "tickets" t SET "closed_by_new" = i."id" FROM "identities" i WHERE i."discord_user_id" = t."closed_by";--> statement-breakpoint
ALTER TABLE "tickets" DROP COLUMN "author_id";--> statement-breakpoint
ALTER TABLE "tickets" DROP COLUMN "claimed_by";--> statement-breakpoint
ALTER TABLE "tickets" DROP COLUMN "closed_by";--> statement-breakpoint
ALTER TABLE "tickets" RENAME COLUMN "author_id_new" TO "author_id";--> statement-breakpoint
ALTER TABLE "tickets" RENAME COLUMN "claimed_by_new" TO "claimed_by";--> statement-breakpoint
ALTER TABLE "tickets" RENAME COLUMN "closed_by_new" TO "closed_by";--> statement-breakpoint
ALTER TABLE "tickets" ALTER COLUMN "author_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "suggestions" ADD COLUMN "author_id_new" uuid;--> statement-breakpoint
UPDATE "suggestions" t SET "author_id_new" = i."id" FROM "identities" i WHERE i."discord_user_id" = t."author_id";--> statement-breakpoint
ALTER TABLE "suggestions" DROP COLUMN "author_id";--> statement-breakpoint
ALTER TABLE "suggestions" RENAME COLUMN "author_id_new" TO "author_id";--> statement-breakpoint
ALTER TABLE "suggestions" ALTER COLUMN "author_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "suggestion_votes" ADD COLUMN "identity_id" uuid;--> statement-breakpoint
UPDATE "suggestion_votes" t SET "identity_id" = i."id" FROM "identities" i WHERE i."discord_user_id" = t."discord_user_id";--> statement-breakpoint
ALTER TABLE "suggestion_votes" DROP COLUMN "discord_user_id";--> statement-breakpoint
ALTER TABLE "suggestion_votes" ALTER COLUMN "identity_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "gift_codes" ADD COLUMN "added_by_new" uuid;--> statement-breakpoint
UPDATE "gift_codes" t SET "added_by_new" = i."id" FROM "identities" i WHERE i."discord_user_id" = t."added_by";--> statement-breakpoint
ALTER TABLE "gift_codes" DROP COLUMN "added_by";--> statement-breakpoint
ALTER TABLE "gift_codes" RENAME COLUMN "added_by_new" TO "added_by";--> statement-breakpoint
ALTER TABLE "translations" ADD COLUMN "author_id_new" uuid;--> statement-breakpoint
UPDATE "translations" t SET "author_id_new" = i."id" FROM "identities" i WHERE i."discord_user_id" = t."author_id";--> statement-breakpoint
ALTER TABLE "translations" DROP COLUMN "author_id";--> statement-breakpoint
ALTER TABLE "translations" RENAME COLUMN "author_id_new" TO "author_id";--> statement-breakpoint
ALTER TABLE "translations" ALTER COLUMN "author_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "translation_requests" ADD COLUMN "identity_id" uuid;--> statement-breakpoint
UPDATE "translation_requests" t SET "identity_id" = i."id" FROM "identities" i WHERE i."discord_user_id" = t."user_id";--> statement-breakpoint
ALTER TABLE "translation_requests" DROP COLUMN "user_id";--> statement-breakpoint
ALTER TABLE "translation_requests" ALTER COLUMN "identity_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "temp_channels" ADD COLUMN "created_by_new" uuid;--> statement-breakpoint
UPDATE "temp_channels" t SET "created_by_new" = i."id" FROM "identities" i WHERE i."discord_user_id" = t."created_by";--> statement-breakpoint
ALTER TABLE "temp_channels" DROP COLUMN "created_by";--> statement-breakpoint
ALTER TABLE "temp_channels" RENAME COLUMN "created_by_new" TO "created_by";--> statement-breakpoint
ALTER TABLE "temp_channels" ALTER COLUMN "created_by" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "donations_panel" ADD COLUMN "updated_by_new" uuid;--> statement-breakpoint
UPDATE "donations_panel" t SET "updated_by_new" = i."id" FROM "identities" i WHERE i."discord_user_id" = t."updated_by";--> statement-breakpoint
ALTER TABLE "donations_panel" DROP COLUMN "updated_by";--> statement-breakpoint
ALTER TABLE "donations_panel" RENAME COLUMN "updated_by_new" TO "updated_by";--> statement-breakpoint
ALTER TABLE "audit_log" ADD COLUMN "actor_id_new" uuid;--> statement-breakpoint
UPDATE "audit_log" t SET "actor_id_new" = i."id" FROM "identities" i WHERE i."discord_user_id" = t."actor_id";--> statement-breakpoint
ALTER TABLE "audit_log" DROP COLUMN "actor_id";--> statement-breakpoint
ALTER TABLE "audit_log" RENAME COLUMN "actor_id_new" TO "actor_id";--> statement-breakpoint
ALTER TABLE "event_rsvps" ADD CONSTRAINT "event_rsvps_occurrence_id_identity_id_pk" PRIMARY KEY("occurrence_id","identity_id");--> statement-breakpoint
ALTER TABLE "event_attendance" ADD CONSTRAINT "event_attendance_occurrence_id_identity_id_pk" PRIMARY KEY("occurrence_id","identity_id");--> statement-breakpoint
ALTER TABLE "suggestion_votes" ADD CONSTRAINT "suggestion_votes_suggestion_id_identity_id_pk" PRIMARY KEY("suggestion_id","identity_id");--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_approved_by_identities_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_accounts" ADD CONSTRAINT "player_accounts_identity_id_members_identity_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."members"("identity_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_created_by_identities_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_rsvps" ADD CONSTRAINT "event_rsvps_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_attendance" ADD CONSTRAINT "event_attendance_identity_id_members_identity_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."members"("identity_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_attendance" ADD CONSTRAINT "event_attendance_marked_by_identities_id_fk" FOREIGN KEY ("marked_by") REFERENCES "public"."identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_author_id_identities_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_claimed_by_identities_id_fk" FOREIGN KEY ("claimed_by") REFERENCES "public"."identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_closed_by_identities_id_fk" FOREIGN KEY ("closed_by") REFERENCES "public"."identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suggestions" ADD CONSTRAINT "suggestions_author_id_identities_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suggestion_votes" ADD CONSTRAINT "suggestion_votes_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gift_codes" ADD CONSTRAINT "gift_codes_added_by_identities_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "translations" ADD CONSTRAINT "translations_author_id_identities_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "translation_requests" ADD CONSTRAINT "translation_requests_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "temp_channels" ADD CONSTRAINT "temp_channels_created_by_identities_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "donations_panel" ADD CONSTRAINT "donations_panel_updated_by_identities_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_actor_id_identities_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "player_accounts_one_main" ON "player_accounts" USING btree ("identity_id") WHERE kind = 'main';--> statement-breakpoint
CREATE INDEX "player_accounts_owner" ON "player_accounts" USING btree ("identity_id");--> statement-breakpoint
CREATE INDEX "event_attendance_member" ON "event_attendance" USING btree ("identity_id");--> statement-breakpoint
CREATE UNIQUE INDEX "tickets_one_open_per_type" ON "tickets" USING btree ("author_id","type") WHERE status <> 'closed';--> statement-breakpoint
CREATE INDEX "suggestions_author_created" ON "suggestions" USING btree ("author_id","created_at");--> statement-breakpoint
CREATE INDEX "suggestion_votes_user" ON "suggestion_votes" USING btree ("identity_id");--> statement-breakpoint
CREATE INDEX "translations_author" ON "translations" USING btree ("author_id");--> statement-breakpoint
CREATE INDEX "translation_requests_user_at" ON "translation_requests" USING btree ("identity_id","at");
