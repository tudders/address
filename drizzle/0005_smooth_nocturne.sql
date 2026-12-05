CREATE TABLE `integration_connection` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`external_account_id` text,
	`display_name` text NOT NULL,
	`auth_mode` text NOT NULL,
	`credential_ref` text NOT NULL,
	`granted_scopes` text DEFAULT '[]' NOT NULL,
	`status` text NOT NULL,
	`expires_at` text,
	`refresh_after` text,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `integration_connection_tenant_idx` ON `integration_connection` (`tenant_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `integration_connection_provider_idx` ON `integration_connection` (`tenant_id`,`provider_id`);--> statement-breakpoint
CREATE TABLE `integration_credential` (
	`credential_ref` text PRIMARY KEY NOT NULL,
	`ciphertext` text NOT NULL,
	`nonce` text NOT NULL,
	`algorithm` text NOT NULL,
	`key_version` integer NOT NULL,
	`created_at` text NOT NULL,
	`rotated_at` text
);
--> statement-breakpoint
CREATE TABLE `integration_execution` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`connection_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`operation_id` text NOT NULL,
	`idempotency_key` text,
	`trace_id` text,
	`outcome` text NOT NULL,
	`failure_code` text,
	`started_at` text NOT NULL,
	`duration_ms` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `integration_execution_tenant_idx` ON `integration_execution` (`tenant_id`,`started_at`);--> statement-breakpoint
CREATE INDEX `integration_execution_connection_idx` ON `integration_execution` (`connection_id`,`started_at`);--> statement-breakpoint
CREATE INDEX `integration_execution_idempotency_idx` ON `integration_execution` (`tenant_id`,`idempotency_key`);