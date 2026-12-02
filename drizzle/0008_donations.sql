CREATE TABLE "donations" (
	"id" serial PRIMARY KEY NOT NULL,
	"message_id" text NOT NULL,
	"kofi_transaction_id" text NOT NULL,
	"type" text NOT NULL,
	"is_public" boolean NOT NULL,
	"from_name" text,
	"message" text,
	"amount" numeric(12, 2) NOT NULL,
	"currency" text NOT NULL,
	"tier_name" text,
	"is_subscription_payment" boolean DEFAULT false NOT NULL,
	"is_first_subscription_payment" boolean DEFAULT false NOT NULL,
	"is_test" boolean DEFAULT false NOT NULL,
	"kofi_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"announced_at" timestamp with time zone,
	"discord_message_id" text,
	CONSTRAINT "donations_message_id_unique" UNIQUE("message_id"),
	CONSTRAINT "donations_amount_not_negative" CHECK ("donations"."amount" >= 0)
);
--> statement-breakpoint
ALTER TABLE "donations_panel" ADD COLUMN "monthly_goal" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "donations_panel" ADD COLUMN "goal_currency" text;--> statement-breakpoint
ALTER TABLE "donations_panel" ADD COLUMN "coffee_price" numeric(8, 2);--> statement-breakpoint
CREATE INDEX "donations_kofi_at" ON "donations" USING btree ("kofi_at");