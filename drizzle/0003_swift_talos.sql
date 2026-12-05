PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_storage_probe` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`label` text NOT NULL,
	`object_key` text NOT NULL,
	`kv_key` text NOT NULL,
	`created_at` integer NOT NULL
);--> statement-breakpoint
INSERT INTO `__new_storage_probe` (`id`, `owner_id`, `label`, `object_key`, `kv_key`, `created_at`)
SELECT `id`, `owner_id`, `label`, `object_key`, 'diagnostics:' || `owner_id` || ':' || `id`, `created_at`
FROM `storage_probe`;--> statement-breakpoint
DROP TABLE `storage_probe`;--> statement-breakpoint
ALTER TABLE `__new_storage_probe` RENAME TO `storage_probe`;--> statement-breakpoint
CREATE UNIQUE INDEX `storage_probe_object_key_unique` ON `storage_probe` (`object_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `storage_probe_kv_key_unique` ON `storage_probe` (`kv_key`);--> statement-breakpoint
CREATE INDEX `storage_probe_owner_created_idx` ON `storage_probe` (`owner_id`,`created_at`);--> statement-breakpoint
PRAGMA foreign_keys=ON;
