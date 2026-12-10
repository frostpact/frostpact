CREATE TABLE "credit_balance" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"balance" integer DEFAULT 0 NOT NULL,
	"reserved" integer DEFAULT 0 NOT NULL,
	"synced_at" timestamp with time zone,
	CONSTRAINT "credit_balance_single" CHECK ("credit_balance"."id" = 1),
	CONSTRAINT "credit_balance_not_negative" CHECK ("credit_balance"."balance" >= 0),
	CONSTRAINT "credit_balance_reserved_not_negative" CHECK ("credit_balance"."reserved" >= 0)
);
--> statement-breakpoint
CREATE TABLE "credit_spends" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"action" text NOT NULL,
	"credits" integer NOT NULL,
	"sent_at" timestamp with time zone,
	CONSTRAINT "credit_spends_action" CHECK ("credit_spends"."action" in ('writing', 'writing_screenshot')),
	CONSTRAINT "credit_spends_credits" CHECK ("credit_spends"."credits" > 0)
);
--> statement-breakpoint
CREATE INDEX "credit_spends_unsent" ON "credit_spends" USING btree ("at") WHERE "credit_spends"."sent_at" is null;