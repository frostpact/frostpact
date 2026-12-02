CREATE INDEX "bridge_messages_reply_to" ON "bridge_messages" USING btree ("reply_to_id");--> statement-breakpoint
CREATE INDEX "media_cache_message" ON "media_cache" USING btree ("bridge_message_id");--> statement-breakpoint
CREATE INDEX "portal_uploads_message" ON "portal_uploads" USING btree ("message_id");