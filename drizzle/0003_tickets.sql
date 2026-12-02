CREATE TABLE "tickets" (
	"id" serial PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"author_id" text NOT NULL,
	"alliance_id" integer,
	"channel_id" text,
	"card_message_id" text,
	"status" text DEFAULT 'open' NOT NULL,
	"claimed_by" text,
	"form_data" jsonb NOT NULL,
	"last_activity_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"closed_by" text,
	"closed_at" timestamp with time zone,
	"close_reason" text,
	"transcript_message_id" text
);
--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_alliance_id_alliances_id_fk" FOREIGN KEY ("alliance_id") REFERENCES "public"."alliances"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "tickets_one_open_per_type" ON "tickets" USING btree ("author_id","type") WHERE status <> 'closed';--> statement-breakpoint
CREATE UNIQUE INDEX "tickets_channel" ON "tickets" USING btree ("channel_id");