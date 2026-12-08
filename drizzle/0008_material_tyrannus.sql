CREATE TABLE `agent_listing` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`born_by_user_id` text NOT NULL,
	`handle` text NOT NULL,
	`name` text NOT NULL,
	`purpose` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_listing_handle_idx` ON `agent_listing` (`handle`);--> statement-breakpoint
CREATE INDEX `agent_listing_organization_id_created_at_idx` ON `agent_listing` (`organization_id`,`created_at`);