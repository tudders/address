DROP INDEX `agent_listing_organization_id_created_at_idx`;--> statement-breakpoint
ALTER TABLE `agent_listing` ADD `profile_version` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
CREATE INDEX `agent_listing_organization_id_created_at_id_idx` ON `agent_listing` (`organization_id`,`created_at`,`id`);