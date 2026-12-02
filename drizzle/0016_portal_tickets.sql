CREATE TABLE "ticket_participants" (
	"ticket_id" integer NOT NULL,
	"identity_id" uuid NOT NULL,
	"added_by" uuid,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticket_participants_ticket_id_identity_id_pk" PRIMARY KEY("ticket_id","identity_id")
);
--> statement-breakpoint
ALTER TABLE "portal_notifications" DROP CONSTRAINT "portal_notifications_type";--> statement-breakpoint
ALTER TABLE "ticket_participants" ADD CONSTRAINT "ticket_participants_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_participants" ADD CONSTRAINT "ticket_participants_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_participants" ADD CONSTRAINT "ticket_participants_added_by_identities_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."identities"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ticket_participants_identity" ON "ticket_participants" USING btree ("identity_id");--> statement-breakpoint
CREATE INDEX "event_occurrences_message" ON "event_occurrences" USING btree ("message_id");--> statement-breakpoint
ALTER TABLE "portal_notifications" ADD CONSTRAINT "portal_notifications_type" CHECK ("portal_notifications"."type" in ('approved', 'rejected', 'discord_linked', 'silenced', 'unsilenced', 'ticket_closed', 'ticket_added', 'suggestion_status'));