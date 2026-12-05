-- Renames every table to `base_<context>_<entity>`, renames the integrations tenancy column to
-- `organization_id`, and adds the organisation hierarchy.
--
-- Written by hand rather than generated: drizzle-kit cannot tell a rename from a drop-and-create
-- without an interactive answer per table, and answering "create" would destroy every row. Renames
-- preserve data; the accompanying snapshot in meta/0007_snapshot.json is the generated final state,
-- so future `db:generate` runs diff correctly against it.

--> statement-breakpoint
ALTER TABLE `user` RENAME TO `base_auth_user`;--> statement-breakpoint
ALTER TABLE `session` RENAME TO `base_auth_session`;--> statement-breakpoint
ALTER TABLE `account` RENAME TO `base_auth_identity`;--> statement-breakpoint
ALTER TABLE `verification` RENAME TO `base_auth_verification_token`;--> statement-breakpoint
ALTER TABLE `item` RENAME TO `base_workspace_item`;--> statement-breakpoint
ALTER TABLE `storage_probe` RENAME TO `base_diagnostics_storage_probe`;--> statement-breakpoint
ALTER TABLE `billing_customer` RENAME TO `base_billing_customer`;--> statement-breakpoint
ALTER TABLE `billing_subscription` RENAME TO `base_billing_subscription`;--> statement-breakpoint
ALTER TABLE `billing_purchase` RENAME TO `base_billing_purchase`;--> statement-breakpoint
ALTER TABLE `billing_credit_ledger` RENAME TO `base_billing_credit_ledger`;--> statement-breakpoint
ALTER TABLE `billing_webhook_event` RENAME TO `base_billing_webhook_event`;--> statement-breakpoint
ALTER TABLE `integration_connection` RENAME TO `base_integration_connection`;--> statement-breakpoint
ALTER TABLE `integration_credential` RENAME TO `base_integration_credential`;--> statement-breakpoint
ALTER TABLE `integration_oauth_state` RENAME TO `base_integration_oauth_state`;--> statement-breakpoint
ALTER TABLE `integration_execution` RENAME TO `base_integration_execution`;--> statement-breakpoint
ALTER TABLE `webhook_delivery` RENAME TO `base_webhook_delivery`;--> statement-breakpoint

-- Tenancy is `organization_id` now, and it means an organisation rather than a borrowed user id.
ALTER TABLE `base_integration_connection` RENAME COLUMN `tenant_id` TO `organization_id`;--> statement-breakpoint
ALTER TABLE `base_integration_oauth_state` RENAME COLUMN `tenant_id` TO `organization_id`;--> statement-breakpoint
ALTER TABLE `base_integration_execution` RENAME COLUMN `tenant_id` TO `organization_id`;--> statement-breakpoint

-- Indexes keep their old names through a table rename, so each one is dropped and recreated.
DROP INDEX IF EXISTS `user_email_unique`;--> statement-breakpoint
DROP INDEX IF EXISTS `session_token_unique`;--> statement-breakpoint
DROP INDEX IF EXISTS `session_userId_idx`;--> statement-breakpoint
DROP INDEX IF EXISTS `account_userId_idx`;--> statement-breakpoint
DROP INDEX IF EXISTS `verification_identifier_idx`;--> statement-breakpoint
DROP INDEX IF EXISTS `item_owner_created_idx`;--> statement-breakpoint
DROP INDEX IF EXISTS `storage_probe_owner_created_idx`;--> statement-breakpoint
DROP INDEX IF EXISTS `storage_probe_object_key_unique`;--> statement-breakpoint
DROP INDEX IF EXISTS `storage_probe_kv_key_unique`;--> statement-breakpoint
DROP INDEX IF EXISTS `billing_customer_user_id_unique`;--> statement-breakpoint
DROP INDEX IF EXISTS `billing_customer_provider_customer_id_unique`;--> statement-breakpoint
DROP INDEX IF EXISTS `billing_subscription_customer_idx`;--> statement-breakpoint
DROP INDEX IF EXISTS `billing_subscription_provider_subscription_id_unique`;--> statement-breakpoint
DROP INDEX IF EXISTS `billing_purchase_customer_idx`;--> statement-breakpoint
DROP INDEX IF EXISTS `billing_purchase_provider_payment_id_unique`;--> statement-breakpoint
DROP INDEX IF EXISTS `billing_credit_ledger_customer_idx`;--> statement-breakpoint
DROP INDEX IF EXISTS `integration_connection_tenant_idx`;--> statement-breakpoint
DROP INDEX IF EXISTS `integration_connection_provider_idx`;--> statement-breakpoint
DROP INDEX IF EXISTS `integration_oauth_state_expiry_idx`;--> statement-breakpoint
DROP INDEX IF EXISTS `integration_execution_tenant_idx`;--> statement-breakpoint
DROP INDEX IF EXISTS `integration_execution_connection_idx`;--> statement-breakpoint
DROP INDEX IF EXISTS `integration_execution_idempotency_idx`;--> statement-breakpoint
DROP INDEX IF EXISTS `webhook_delivery_source_delivery_idx`;--> statement-breakpoint
DROP INDEX IF EXISTS `webhook_delivery_received_idx`;--> statement-breakpoint

CREATE UNIQUE INDEX `base_auth_user_email_unique` ON `base_auth_user` (`email`);--> statement-breakpoint
CREATE UNIQUE INDEX `base_auth_session_token_unique` ON `base_auth_session` (`token`);--> statement-breakpoint
CREATE INDEX `base_auth_session_userId_idx` ON `base_auth_session` (`user_id`);--> statement-breakpoint
CREATE INDEX `base_auth_identity_userId_idx` ON `base_auth_identity` (`user_id`);--> statement-breakpoint
CREATE INDEX `base_auth_verification_token_identifier_idx` ON `base_auth_verification_token` (`identifier`);--> statement-breakpoint
CREATE INDEX `base_workspace_item_owner_created_idx` ON `base_workspace_item` (`owner_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `base_diagnostics_storage_probe_owner_created_idx` ON `base_diagnostics_storage_probe` (`owner_id`,`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `base_diagnostics_storage_probe_object_key_unique` ON `base_diagnostics_storage_probe` (`object_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `base_diagnostics_storage_probe_kv_key_unique` ON `base_diagnostics_storage_probe` (`kv_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `base_billing_customer_user_id_unique` ON `base_billing_customer` (`user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `base_billing_customer_provider_customer_id_unique` ON `base_billing_customer` (`provider_customer_id`);--> statement-breakpoint
CREATE INDEX `base_billing_subscription_customer_idx` ON `base_billing_subscription` (`customer_id`,`updated_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `base_billing_subscription_provider_subscription_id_unique` ON `base_billing_subscription` (`provider_subscription_id`);--> statement-breakpoint
CREATE INDEX `base_billing_purchase_customer_idx` ON `base_billing_purchase` (`customer_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `base_billing_purchase_provider_payment_id_unique` ON `base_billing_purchase` (`provider_payment_id`);--> statement-breakpoint
CREATE INDEX `base_billing_credit_ledger_customer_idx` ON `base_billing_credit_ledger` (`customer_id`);--> statement-breakpoint
CREATE INDEX `base_integration_connection_org_idx` ON `base_integration_connection` (`organization_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `base_integration_connection_provider_idx` ON `base_integration_connection` (`organization_id`,`provider_id`);--> statement-breakpoint
CREATE INDEX `base_integration_oauth_state_expiry_idx` ON `base_integration_oauth_state` (`expires_at`);--> statement-breakpoint
CREATE INDEX `base_integration_execution_org_idx` ON `base_integration_execution` (`organization_id`,`started_at`);--> statement-breakpoint
CREATE INDEX `base_integration_execution_connection_idx` ON `base_integration_execution` (`connection_id`,`started_at`);--> statement-breakpoint
CREATE INDEX `base_integration_execution_idempotency_idx` ON `base_integration_execution` (`organization_id`,`idempotency_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `base_webhook_delivery_source_delivery_idx` ON `base_webhook_delivery` (`source`,`delivery_id`);--> statement-breakpoint
CREATE INDEX `base_webhook_delivery_received_idx` ON `base_webhook_delivery` (`received_at`);--> statement-breakpoint

-- The organisation hierarchy: organisation -> member -> user, plus the invitation that adds a member.
ALTER TABLE `base_auth_session` ADD `active_organization_id` text;--> statement-breakpoint

CREATE TABLE `base_auth_organization` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`slug` text NOT NULL,
	`logo` text,
	`created_at` integer NOT NULL,
	`metadata` text
);--> statement-breakpoint
CREATE UNIQUE INDEX `base_auth_organization_slug_unique` ON `base_auth_organization` (`slug`);--> statement-breakpoint
CREATE UNIQUE INDEX `base_auth_organization_slug_uidx` ON `base_auth_organization` (`slug`);--> statement-breakpoint

CREATE TABLE `base_auth_member` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text DEFAULT 'member' NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `base_auth_organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `base_auth_user`(`id`) ON UPDATE no action ON DELETE cascade
);--> statement-breakpoint
CREATE INDEX `base_auth_member_organizationId_idx` ON `base_auth_member` (`organization_id`);--> statement-breakpoint
CREATE INDEX `base_auth_member_userId_idx` ON `base_auth_member` (`user_id`);--> statement-breakpoint

CREATE TABLE `base_auth_invitation` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`email` text NOT NULL,
	`role` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`inviter_id` text NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `base_auth_organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`inviter_id`) REFERENCES `base_auth_user`(`id`) ON UPDATE no action ON DELETE cascade
);--> statement-breakpoint
CREATE INDEX `base_auth_invitation_organizationId_idx` ON `base_auth_invitation` (`organization_id`);--> statement-breakpoint
CREATE INDEX `base_auth_invitation_email_idx` ON `base_auth_invitation` (`email`);
