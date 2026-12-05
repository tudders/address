CREATE TABLE `integration_oauth_state` (
	`state` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`user_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`code_verifier` text,
	`redirect_path` text NOT NULL,
	`connection_id` text,
	`created_at` text NOT NULL,
	`expires_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `integration_oauth_state_expiry_idx` ON `integration_oauth_state` (`expires_at`);