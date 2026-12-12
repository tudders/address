PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_place_listing` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`created_by` text NOT NULL,
	`slug` text,
	`title` text NOT NULL,
	`description` text NOT NULL,
	`visibility` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_place_listing`("id", "organization_id", "created_by", "slug", "title", "description", "visibility", "created_at", "updated_at") SELECT "id", "organization_id", "created_by", "slug", "title", "description", "visibility", "created_at", "updated_at" FROM `place_listing`;--> statement-breakpoint
DROP TABLE `place_listing`;--> statement-breakpoint
ALTER TABLE `__new_place_listing` RENAME TO `place_listing`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `place_listing_slug_organization_id_idx` ON `place_listing` (`slug`,`organization_id`);--> statement-breakpoint
CREATE INDEX `place_listing_organization_id_created_at_idx` ON `place_listing` (`organization_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `place_listing_visibility_created_at_id_idx` ON `place_listing` (`visibility`,`created_at`,`id`);