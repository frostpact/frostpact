CREATE TABLE "gift_code_queue" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"paused_reason" text,
	"paused_at" timestamp with time zone,
	"unknown_streak" integer DEFAULT 0 NOT NULL,
	"source_failures" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gift_code_redemptions" (
	"code" text NOT NULL,
	"fid" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"next_attempt_at" timestamp with time zone,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "gift_code_redemptions_code_fid_pk" PRIMARY KEY("code","fid")
);
--> statement-breakpoint
CREATE TABLE "gift_codes" (
	"code" text PRIMARY KEY NOT NULL,
	"source" text NOT NULL,
	"added_by" text,
	"status" text DEFAULT 'validating' NOT NULL,
	"first_seen_at" timestamp with time zone NOT NULL,
	"validated_at" timestamp with time zone,
	"progress_message_id" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "player_accounts" ALTER COLUMN "giftcodes_enabled" SET DEFAULT false;--> statement-breakpoint
ALTER TABLE "gift_code_redemptions" ADD CONSTRAINT "gift_code_redemptions_code_gift_codes_code_fk" FOREIGN KEY ("code") REFERENCES "public"."gift_codes"("code") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gift_code_redemptions" ADD CONSTRAINT "gift_code_redemptions_fid_player_accounts_fid_fk" FOREIGN KEY ("fid") REFERENCES "public"."player_accounts"("fid") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "gift_code_redemptions_fid" ON "gift_code_redemptions" USING btree ("fid");--> statement-breakpoint
CREATE INDEX "gift_codes_status" ON "gift_codes" USING btree ("status","first_seen_at");--> statement-breakpoint
-- Opt-in (plan 3a): nobody has agreed yet, so every existing account starts with gift codes off.
UPDATE "player_accounts" SET "giftcodes_enabled" = false;
