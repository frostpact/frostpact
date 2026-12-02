CREATE TABLE "suggestion_votes" (
	"suggestion_id" integer NOT NULL,
	"discord_user_id" text NOT NULL,
	"value" smallint NOT NULL,
	CONSTRAINT "suggestion_votes_suggestion_id_discord_user_id_pk" PRIMARY KEY("suggestion_id","discord_user_id"),
	CONSTRAINT "suggestion_votes_value" CHECK ("suggestion_votes"."value" in (-1, 1))
);
--> statement-breakpoint
CREATE TABLE "suggestions" (
	"id" serial PRIMARY KEY NOT NULL,
	"alliance_id" integer,
	"author_id" text NOT NULL,
	"anonymous" boolean NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"author_name" text,
	"status" text DEFAULT 'open' NOT NULL,
	"status_reason" text,
	"thread_id" text,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "suggestion_votes" ADD CONSTRAINT "suggestion_votes_suggestion_id_suggestions_id_fk" FOREIGN KEY ("suggestion_id") REFERENCES "public"."suggestions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suggestions" ADD CONSTRAINT "suggestions_alliance_id_alliances_id_fk" FOREIGN KEY ("alliance_id") REFERENCES "public"."alliances"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "suggestion_votes_user" ON "suggestion_votes" USING btree ("discord_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "suggestions_thread" ON "suggestions" USING btree ("thread_id");--> statement-breakpoint
CREATE INDEX "suggestions_author_created" ON "suggestions" USING btree ("author_id","created_at");