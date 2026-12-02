CREATE TABLE "calendar_tokens" (
	"identity_id" uuid PRIMARY KEY NOT NULL,
	"token_hash" text NOT NULL,
	"language" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "calendar_tokens_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "calendar_tokens_language" CHECK ("calendar_tokens"."language" in ('en', 'ru', 'tr', 'zh-CN'))
);
--> statement-breakpoint
CREATE TABLE "portal_notifications" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"identity_id" uuid NOT NULL,
	"type" text NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone,
	CONSTRAINT "portal_notifications_type" CHECK ("portal_notifications"."type" in ('approved', 'rejected', 'discord_linked', 'silenced', 'unsilenced', 'ticket_closed', 'ticket_added'))
);
--> statement-breakpoint
CREATE TABLE "push_subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"identity_id" uuid NOT NULL,
	"session_hash" text NOT NULL,
	"endpoint" text NOT NULL,
	"p256dh" text NOT NULL,
	"auth" text NOT NULL,
	"language" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_ok_at" timestamp with time zone,
	"failures" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "push_subscriptions_endpoint_unique" UNIQUE("endpoint"),
	CONSTRAINT "push_subscriptions_language" CHECK ("push_subscriptions"."language" in ('en', 'ru', 'tr', 'zh-CN'))
);
--> statement-breakpoint
ALTER TABLE "portal_prefs" ALTER COLUMN "language" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "portal_prefs" ADD COLUMN "push_mention" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "portal_prefs" ADD COLUMN "push_event" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "portal_prefs" ADD COLUMN "push_ticket" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "portal_prefs" ADD COLUMN "push_staff" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "calendar_tokens" ADD CONSTRAINT "calendar_tokens_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_notifications" ADD CONSTRAINT "portal_notifications_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_session_hash_web_sessions_token_hash_fk" FOREIGN KEY ("session_hash") REFERENCES "public"."web_sessions"("token_hash") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "portal_notifications_identity" ON "portal_notifications" USING btree ("identity_id","id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "portal_notifications_created" ON "portal_notifications" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "push_subscriptions_identity" ON "push_subscriptions" USING btree ("identity_id");--> statement-breakpoint
CREATE INDEX "push_subscriptions_session" ON "push_subscriptions" USING btree ("session_hash");