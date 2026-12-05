CREATE TABLE "portal_follows" (
	"identity_id" uuid NOT NULL,
	"channel_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "portal_follows_identity_id_channel_id_pk" PRIMARY KEY("identity_id","channel_id")
);
--> statement-breakpoint
ALTER TABLE "portal_follows" ADD CONSTRAINT "portal_follows_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_follows" ADD CONSTRAINT "portal_follows_channel_id_portal_channels_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."portal_channels"("channel_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "portal_follows_channel" ON "portal_follows" USING btree ("channel_id");