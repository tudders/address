CREATE TABLE `webhook_delivery` (
	`id` text PRIMARY KEY NOT NULL,
	`source` text NOT NULL,
	`delivery_id` text NOT NULL,
	`event_type` text NOT NULL,
	`payload` text NOT NULL,
	`received_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `webhook_delivery_source_delivery_idx` ON `webhook_delivery` (`source`,`delivery_id`);--> statement-breakpoint
CREATE INDEX `webhook_delivery_received_idx` ON `webhook_delivery` (`received_at`);