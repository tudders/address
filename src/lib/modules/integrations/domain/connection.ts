// A connection is one configured provider account belonging to a tenant. Providers are code;
// connections are data. The record references credentials by `credentialRef` and never holds secret
// material itself -- that lives behind the credential vault.

import type { IntegrationAuthMode } from './integration-manifest';

export const integrationConnectionStatuses = ['active', 'expired', 'revoked', 'error'] as const;

export type IntegrationConnectionStatus = (typeof integrationConnectionStatuses)[number];

export type IntegrationConnection = {
	id: string;
	organizationId: string;
	providerId: string;
	/**
	 * The account's id at the vendor, when the provider can determine it. API-key providers with no
	 * identity endpoint legitimately have none, and inventing one would make two different accounts
	 * look like the same account.
	 */
	externalAccountId: string | null;
	displayName: string;
	authMode: IntegrationAuthMode;
	credentialRef: string;
	grantedScopes: readonly string[];
	status: IntegrationConnectionStatus;
	expiresAt: string | null;
	refreshAfter: string | null;
	createdBy: string;
	createdAt: string;
	updatedAt: string;
};

/**
 * What the browser is allowed to know about a connection. The credential ref, the tenant id, and the
 * creating user stay server-side: the ref is the key to secret material and the other two are not
 * the browser's business. Anything sent to a page goes through here rather than being hand-picked at
 * each call site, so a new field on the record is not accidentally published.
 */
export type ConnectionSummary = {
	id: string;
	providerId: string;
	displayName: string;
	authMode: IntegrationAuthMode;
	status: IntegrationConnectionStatus;
	externalAccountId: string | null;
	grantedScopes: readonly string[];
	expiresAt: string | null;
	/**
	 * When the executor will renew the access token. Published because a page showing why a call
	 * refreshed needs it, and it says nothing secret: it is a timestamp, not a token.
	 */
	refreshAfter: string | null;
	createdAt: string;
	updatedAt: string;
};

export function toConnectionSummary(connection: IntegrationConnection): ConnectionSummary {
	return {
		id: connection.id,
		providerId: connection.providerId,
		displayName: connection.displayName,
		authMode: connection.authMode,
		status: connection.status,
		externalAccountId: connection.externalAccountId,
		grantedScopes: connection.grantedScopes,
		expiresAt: connection.expiresAt,
		refreshAfter: connection.refreshAfter,
		createdAt: connection.createdAt,
		updatedAt: connection.updatedAt
	};
}

/**
 * Whether the executor may run an operation through this connection. Only `active` qualifies: an
 * expired, revoked, or errored connection would advertise operations the executor is going to
 * reject, which for the AI/MCP path means handing a model tools that cannot succeed.
 */
export function canExecute(connection: Pick<IntegrationConnection, 'status'>): boolean {
	return connection.status === 'active';
}

/** Whether reconnecting can plausibly restore the connection, which is every non-active state. */
export function needsAttention(connection: Pick<IntegrationConnection, 'status'>): boolean {
	return !canExecute(connection);
}

export function isIntegrationConnectionStatus(value: string): value is IntegrationConnectionStatus {
	return (integrationConnectionStatuses as readonly string[]).includes(value);
}

/**
 * Credential refs are opaque and unique per stored secret, never derived from the connection id.
 * Reconnecting writes a new ref and deletes the old one, so rotation never overwrites material a
 * concurrent execution is still reading.
 */
export function newCredentialRef(): string {
	return `cred_${crypto.randomUUID()}`;
}
