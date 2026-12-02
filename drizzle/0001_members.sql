CREATE TABLE "members" (
	"discord_user_id" text PRIMARY KEY NOT NULL,
	"alliance_id" integer NOT NULL,
	"rank" text DEFAULT 'R1' NOT NULL,
	"status" text NOT NULL,
	"review_message_id" text,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"approved_by" text,
	"approved_at" timestamp with time zone,
	"rejected_reason" text,
	"rejected_at" timestamp with time zone,
	"previously_approved" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "player_accounts" (
	"fid" text PRIMARY KEY NOT NULL,
	"discord_user_id" text NOT NULL,
	"kind" text NOT NULL,
	"nickname" text NOT NULL,
	"furnace_level" integer,
	"kid" integer,
	"data_source" text NOT NULL,
	"ingame_alliance_tag" text,
	"ingame_rank" text,
	"alliance_mismatch_days" integer DEFAULT 0 NOT NULL,
	"last_synced_at" timestamp with time zone,
	"giftcodes_enabled" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_alliance_id_alliances_id_fk" FOREIGN KEY ("alliance_id") REFERENCES "public"."alliances"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_accounts" ADD CONSTRAINT "player_accounts_discord_user_id_members_discord_user_id_fk" FOREIGN KEY ("discord_user_id") REFERENCES "public"."members"("discord_user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "player_accounts_one_main" ON "player_accounts" USING btree ("discord_user_id") WHERE kind = 'main';--> statement-breakpoint
CREATE INDEX "player_accounts_owner" ON "player_accounts" USING btree ("discord_user_id");