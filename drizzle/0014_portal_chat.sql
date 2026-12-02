CREATE TABLE "bridge_messages" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"channel_id" text NOT NULL,
	"discord_message_id" text,
	"author_identity_id" uuid,
	"author_discord_id" text,
	"author_name" text,
	"via_portal" boolean DEFAULT false NOT NULL,
	"content" text DEFAULT '' NOT NULL,
	"reply_to_id" bigint,
	"embeds" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"attachments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"reactions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"mentioned_identity_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"status" text DEFAULT 'sent' NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"edited_at" timestamp with time zone,
	CONSTRAINT "bridge_messages_discord_message_id_unique" UNIQUE("discord_message_id"),
	CONSTRAINT "bridge_messages_status" CHECK ("bridge_messages"."status" in ('sent', 'sending', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "media_cache" (
	"key" text PRIMARY KEY NOT NULL,
	"bridge_message_id" bigint,
	"file" text NOT NULL,
	"content_type" text NOT NULL,
	"size" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "portal_channel_mutes" (
	"identity_id" uuid NOT NULL,
	"channel_id" text NOT NULL,
	CONSTRAINT "portal_channel_mutes_identity_id_channel_id_pk" PRIMARY KEY("identity_id","channel_id")
);
--> statement-breakpoint
CREATE TABLE "portal_channels" (
	"channel_id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"parent_id" text,
	"webhook_id" text NOT NULL,
	"webhook_token_enc" text NOT NULL,
	"linked_by" uuid,
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_message_id" text,
	CONSTRAINT "portal_channels_kind" CHECK ("portal_channels"."kind" in ('linked', 'ticket', 'suggestion'))
);
--> statement-breakpoint
CREATE TABLE "portal_reads" (
	"identity_id" uuid NOT NULL,
	"channel_id" text NOT NULL,
	"last_read_id" bigint NOT NULL,
	CONSTRAINT "portal_reads_identity_id_channel_id_pk" PRIMARY KEY("identity_id","channel_id")
);
--> statement-breakpoint
CREATE TABLE "portal_silences" (
	"identity_id" uuid PRIMARY KEY NOT NULL,
	"until" timestamp with time zone NOT NULL,
	"by" uuid,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "portal_uploads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"identity_id" uuid NOT NULL,
	"mime" text NOT NULL,
	"size" integer NOT NULL,
	"message_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "portal_uploads_mime" CHECK ("portal_uploads"."mime" in ('image/jpeg', 'image/png', 'image/webp', 'image/gif'))
);
--> statement-breakpoint
ALTER TABLE "bridge_messages" ADD CONSTRAINT "bridge_messages_channel_id_portal_channels_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."portal_channels"("channel_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bridge_messages" ADD CONSTRAINT "bridge_messages_author_identity_id_identities_id_fk" FOREIGN KEY ("author_identity_id") REFERENCES "public"."identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bridge_messages" ADD CONSTRAINT "bridge_messages_reply_to_id_bridge_messages_id_fk" FOREIGN KEY ("reply_to_id") REFERENCES "public"."bridge_messages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_cache" ADD CONSTRAINT "media_cache_bridge_message_id_bridge_messages_id_fk" FOREIGN KEY ("bridge_message_id") REFERENCES "public"."bridge_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_channel_mutes" ADD CONSTRAINT "portal_channel_mutes_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_channel_mutes" ADD CONSTRAINT "portal_channel_mutes_channel_id_portal_channels_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."portal_channels"("channel_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_channels" ADD CONSTRAINT "portal_channels_linked_by_identities_id_fk" FOREIGN KEY ("linked_by") REFERENCES "public"."identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_reads" ADD CONSTRAINT "portal_reads_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_reads" ADD CONSTRAINT "portal_reads_channel_id_portal_channels_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."portal_channels"("channel_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_silences" ADD CONSTRAINT "portal_silences_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_silences" ADD CONSTRAINT "portal_silences_by_identities_id_fk" FOREIGN KEY ("by") REFERENCES "public"."identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_uploads" ADD CONSTRAINT "portal_uploads_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_uploads" ADD CONSTRAINT "portal_uploads_message_id_bridge_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."bridge_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bridge_messages_channel" ON "bridge_messages" USING btree ("channel_id","id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "bridge_messages_portal_author" ON "bridge_messages" USING btree ("author_identity_id") WHERE "bridge_messages"."via_portal";--> statement-breakpoint
CREATE INDEX "media_cache_last_used" ON "media_cache" USING btree ("last_used_at");--> statement-breakpoint
CREATE INDEX "portal_uploads_created" ON "portal_uploads" USING btree ("created_at");