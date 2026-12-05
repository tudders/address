CREATE TABLE `storage_probe` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`label` text NOT NULL,
	`object_key` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `storage_probe_object_key_unique` ON `storage_probe` (`object_key`);--> statement-breakpoint
CREATE INDEX `storage_probe_owner_created_idx` ON `storage_probe` (`owner_id`,`created_at`);