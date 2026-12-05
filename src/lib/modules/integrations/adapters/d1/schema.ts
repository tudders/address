import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

import { integrationConnectionStatuses } from '../../domain/connection';

// Note on `organization_id` and `created_by`: there is deliberately no foreign key to auth's `user` table.
// Declaring one would mean importing another module's schema, which is the coupling this
// architecture forbids. The two contexts share a database, not a schema.
//
// Timestamps here are ISO-8601 text rather than epoch integers because the connection record is a
// port-level type shared with providers and the browser, and an ISO string is the one representation
// that survives that trip unchanged.

export const integrationConnection = sqliteTable(
	'base_integration_connection',
	{
		id: text('id').primaryKey(),
		organizationId: text('organization_id').notNull(),
		providerId: text('provider_id').notNull(),
		/** Null when the provider cannot identify the account, which API-key providers often cannot. */
		externalAccountId: text('external_account_id'),
		displayName: text('display_name').notNull(),
		authMode: text('auth_mode', { enum: ['oauth2', 'api-key', 'custom'] }).notNull(),
		/** Opaque pointer into the credential vault. Never the secret itself. */
		credentialRef: text('credential_ref').notNull(),
		/** JSON array. Empty for API-key connections, which grant no scopes. */
		grantedScopes: text('granted_scopes').notNull().default('[]'),
		status: text('status', { enum: integrationConnectionStatuses }).notNull(),
		expiresAt: text('expires_at'),
		refreshAfter: text('refresh_after'),
		createdBy: text('created_by').notNull(),
		createdAt: text('created_at').notNull(),
		updatedAt: text('updated_at').notNull()
	},
	(table) => [
		index('base_integration_connection_org_idx').on(table.organizationId, table.createdAt),
		index('base_integration_connection_provider_idx').on(table.organizationId, table.providerId)
	]
);

// Ciphertext only. `nonce`, `algorithm`, and `key_version` travel with the payload so a key can be
// rotated by writing new rows under a new version while old rows stay decryptable.
export const integrationCredential = sqliteTable('base_integration_credential', {
	credentialRef: text('credential_ref').primaryKey(),
	ciphertext: text('ciphertext').notNull(),
	nonce: text('nonce').notNull(),
	algorithm: text('algorithm').notNull(),
	keyVersion: integer('key_version').notNull(),
	createdAt: text('created_at').notNull(),
	rotatedAt: text('rotated_at')
});

// In-flight OAuth authorizations. Short-lived by design: a row exists only between the redirect to
// the vendor and the callback, and `consume` deletes it. The PKCE verifier lives here rather than in
// a cookie so it never travels through the browser.
export const integrationOauthState = sqliteTable(
	'base_integration_oauth_state',
	{
		state: text('state').primaryKey(),
		organizationId: text('organization_id').notNull(),
		userId: text('user_id').notNull(),
		providerId: text('provider_id').notNull(),
		codeVerifier: text('code_verifier'),
		redirectPath: text('redirect_path').notNull(),
		connectionId: text('connection_id'),
		createdAt: text('created_at').notNull(),
		expiresAt: text('expires_at').notNull()
	},
	(table) => [index('base_integration_oauth_state_expiry_idx').on(table.expiresAt)]
);

// Metadata only, by design: what happened, never what was sent. Payload retention is product policy
// and belongs behind a module-owned port, not in the kernel's execution log.
export const integrationExecution = sqliteTable(
	'base_integration_execution',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		organizationId: text('organization_id').notNull(),
		connectionId: text('connection_id').notNull(),
		providerId: text('provider_id').notNull(),
		operationId: text('operation_id').notNull(),
		idempotencyKey: text('idempotency_key'),
		traceId: text('trace_id'),
		outcome: text('outcome', { enum: ['success', 'failure'] }).notNull(),
		failureCode: text('failure_code'),
		startedAt: text('started_at').notNull(),
		durationMs: integer('duration_ms').notNull()
	},
	(table) => [
		index('base_integration_execution_org_idx').on(table.organizationId, table.startedAt),
		index('base_integration_execution_connection_idx').on(table.connectionId, table.startedAt),
		index('base_integration_execution_idempotency_idx').on(
			table.organizationId,
			table.idempotencyKey
		)
	]
);
