CREATE TABLE "ai_usage" (
	"month" date PRIMARY KEY NOT NULL,
	"input_tokens" bigint DEFAULT 0 NOT NULL,
	"output_tokens" bigint DEFAULT 0 NOT NULL,
	"cost_usd" numeric(12, 6) DEFAULT 0 NOT NULL,
	"warned_at" timestamp with time zone,
	"exhausted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "translation_replies" (
	"message_id" text NOT NULL,
	"target_lang" text NOT NULL,
	"channel_id" text NOT NULL,
	"reply_id" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "translation_replies_message_id_target_lang_pk" PRIMARY KEY("message_id","target_lang")
);
--> statement-breakpoint
CREATE TABLE "translation_requests" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "translations" (
	"message_id" text NOT NULL,
	"target_lang" text NOT NULL,
	"author_id" text NOT NULL,
	"source_hash" text NOT NULL,
	"source_lang" text NOT NULL,
	"already_in_target" boolean DEFAULT false NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "translations_message_id_target_lang_pk" PRIMARY KEY("message_id","target_lang")
);
--> statement-breakpoint
CREATE INDEX "translation_requests_user_at" ON "translation_requests" USING btree ("user_id","at");--> statement-breakpoint
CREATE INDEX "translations_created" ON "translations" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "translations_author" ON "translations" USING btree ("author_id");