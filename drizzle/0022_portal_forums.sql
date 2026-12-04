CREATE TABLE "forum_posts" (
	"thread_id" text PRIMARY KEY NOT NULL,
	"forum_id" text NOT NULL,
	"title" text NOT NULL,
	"owner_discord_id" text,
	"owner_identity_id" uuid,
	"created_at" timestamp with time zone NOT NULL,
	"archived_at" timestamp with time zone,
	"pinned" boolean DEFAULT false NOT NULL,
	"archived" boolean DEFAULT false NOT NULL,
	"locked" boolean DEFAULT false NOT NULL,
	"tag_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"history_loaded" boolean DEFAULT false NOT NULL,
	"search_text" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
ALTER TABLE "portal_channels" DROP CONSTRAINT "portal_channels_kind";--> statement-breakpoint
ALTER TABLE "forum_posts" ADD CONSTRAINT "forum_posts_thread_id_portal_channels_channel_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."portal_channels"("channel_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forum_posts" ADD CONSTRAINT "forum_posts_owner_identity_id_identities_id_fk" FOREIGN KEY ("owner_identity_id") REFERENCES "public"."identities"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "forum_posts_forum" ON "forum_posts" USING btree ("forum_id");--> statement-breakpoint
CREATE INDEX "portal_channels_parent" ON "portal_channels" USING btree ("parent_id");--> statement-breakpoint
ALTER TABLE "portal_channels" ADD CONSTRAINT "portal_channels_kind" CHECK ("portal_channels"."kind" in ('linked', 'ticket', 'suggestion', 'forum'));