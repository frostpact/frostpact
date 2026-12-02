ALTER TABLE "calendar_tokens" DROP CONSTRAINT "calendar_tokens_language";--> statement-breakpoint
-- portal_prefs_language came by hand in the 0013 and is not in the 0019 snapshot: drizzle-kit only adds it.
ALTER TABLE "portal_prefs" DROP CONSTRAINT "portal_prefs_language";--> statement-breakpoint
ALTER TABLE "push_subscriptions" DROP CONSTRAINT "push_subscriptions_language";--> statement-breakpoint
ALTER TABLE "calendar_tokens" ADD CONSTRAINT "calendar_tokens_language" CHECK ("calendar_tokens"."language" in ('en', 'ru', 'tr', 'zh-CN', 'de', 'fr', 'es', 'pt-BR', 'it'));--> statement-breakpoint
ALTER TABLE "portal_prefs" ADD CONSTRAINT "portal_prefs_language" CHECK ("portal_prefs"."language" in ('en', 'ru', 'tr', 'zh-CN', 'de', 'fr', 'es', 'pt-BR', 'it'));--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_language" CHECK ("push_subscriptions"."language" in ('en', 'ru', 'tr', 'zh-CN', 'de', 'fr', 'es', 'pt-BR', 'it'));