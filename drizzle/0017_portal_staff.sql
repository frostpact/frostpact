ALTER TABLE "login_links" DROP CONSTRAINT "login_links_purpose";--> statement-breakpoint
ALTER TABLE "login_links" ADD CONSTRAINT "login_links_purpose" CHECK ("purpose" in ('portal', 'staff'));
