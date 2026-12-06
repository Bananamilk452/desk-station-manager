DROP INDEX "agent_approvals_run_idx";--> statement-breakpoint
DROP INDEX "audit_log_action_idx";--> statement-breakpoint
DROP INDEX "llm_usage_at_idx";--> statement-breakpoint
DROP INDEX "notifications_created_idx";--> statement-breakpoint
DROP INDEX "mail_messages_folder_date_idx";--> statement-breakpoint
CREATE INDEX "agent_approvals_pending_idx" ON "agent_approvals" USING btree ("created_at") WHERE "agent_approvals"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "agent_approvals_notification_idx" ON "agent_approvals" USING btree ("notification_id");--> statement-breakpoint
CREATE INDEX "audit_log_action_id_idx" ON "audit_log" USING btree ("action","id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "llm_usage_at_cost_idx" ON "llm_usage" USING btree ("at","cost");--> statement-breakpoint
CREATE INDEX "notifications_updated_idx" ON "notifications" USING btree ("updated_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "notifications_unread_idx" ON "notifications" USING btree ("updated_at" DESC NULLS FIRST,"id" DESC NULLS FIRST) WHERE "notifications"."read_at" is null;--> statement-breakpoint
CREATE INDEX "mail_drafts_source_message_idx" ON "mail_drafts" USING btree ("source_message_id");--> statement-breakpoint
CREATE INDEX "mail_messages_folder_unread_idx" ON "mail_messages" USING btree ("folder_id","date" DESC NULLS FIRST,"id" DESC NULLS FIRST) WHERE "mail_messages"."seen" = false;--> statement-breakpoint
CREATE INDEX "mail_messages_folder_date_idx" ON "mail_messages" USING btree ("folder_id","date" DESC NULLS FIRST,"id" DESC NULLS FIRST);