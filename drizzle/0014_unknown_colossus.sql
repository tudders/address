ALTER TABLE `agent_listing` ADD `birth_key` text;--> statement-breakpoint
CREATE UNIQUE INDEX `agent_listing_birth_key_idx` ON `agent_listing` (`born_by_user_id`,`birth_key`);