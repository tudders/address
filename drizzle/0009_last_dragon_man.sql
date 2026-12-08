CREATE TABLE `place_listing` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`created_by` text NOT NULL,
	`slug` text NOT NULL,
	`title` text NOT NULL,
	`description` text NOT NULL,
	`visibility` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `place_listing_slug_idx` ON `place_listing` (`slug`);--> statement-breakpoint
CREATE INDEX `place_listing_organization_id_created_at_idx` ON `place_listing` (`organization_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `place_listing_visibility_created_at_id_idx` ON `place_listing` (`visibility`,`created_at`,`id`);