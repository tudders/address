CREATE TABLE `billing_credit_ledger` (
	`id` text PRIMARY KEY NOT NULL,
	`customer_id` text NOT NULL,
	`delta` integer NOT NULL,
	`reason` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`customer_id`) REFERENCES `billing_customer`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `billing_credit_ledger_customer_idx` ON `billing_credit_ledger` (`customer_id`);--> statement-breakpoint
CREATE TABLE `billing_customer` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`provider_customer_id` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `billing_customer_user_id_unique` ON `billing_customer` (`user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `billing_customer_provider_customer_id_unique` ON `billing_customer` (`provider_customer_id`);--> statement-breakpoint
CREATE TABLE `billing_purchase` (
	`id` text PRIMARY KEY NOT NULL,
	`customer_id` text NOT NULL,
	`product_id` text NOT NULL,
	`provider_payment_id` text NOT NULL,
	`amount` integer NOT NULL,
	`currency` text NOT NULL,
	`status` text DEFAULT 'paid' NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`customer_id`) REFERENCES `billing_customer`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `billing_purchase_provider_payment_id_unique` ON `billing_purchase` (`provider_payment_id`);--> statement-breakpoint
CREATE INDEX `billing_purchase_customer_idx` ON `billing_purchase` (`customer_id`);--> statement-breakpoint
CREATE TABLE `billing_subscription` (
	`id` text PRIMARY KEY NOT NULL,
	`customer_id` text NOT NULL,
	`provider_subscription_id` text NOT NULL,
	`plan_id` text NOT NULL,
	`status` text NOT NULL,
	`current_period_end` integer NOT NULL,
	`cancel_at_period_end` integer DEFAULT false NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`customer_id`) REFERENCES `billing_customer`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `billing_subscription_provider_subscription_id_unique` ON `billing_subscription` (`provider_subscription_id`);--> statement-breakpoint
CREATE INDEX `billing_subscription_customer_idx` ON `billing_subscription` (`customer_id`,`updated_at`);--> statement-breakpoint
CREATE TABLE `billing_webhook_event` (
	`id` text PRIMARY KEY NOT NULL,
	`type` text NOT NULL,
	`processed_at` integer NOT NULL
);
