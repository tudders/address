import { newCredentialRef, type IntegrationConnection } from '../domain/connection';
import { ACCESS_TOKEN_FIELD, REFRESH_TOKEN_FIELD } from '../domain/integration-descriptor';
import { refreshAfterOf } from './complete-authorization';
import type { IntegrationDependencies } from './dependencies';
import type { IntegrationProvider } from '../ports/integration-provider';
import type { IntegrationResult } from '../domain/integration-result';

export type RefreshOutcome = {
	connection: IntegrationConnection;
	credentials: Readonly<Record<string, string>>;
};

/** Whether the access token behind this connection is due to be replaced. */
export function needsRefresh(connection: IntegrationConnection, now = new Date()): boolean {
	if (connection.status === 'revoked') return false;
	if (connection.status === 'expired' || connection.status === 'error') return true;
	if (!connection.refreshAfter) return false;
	return new Date(connection.refreshAfter).getTime() <= now.getTime();
}

/**
 * Exchanges a refresh token for a new access token and stores the result. This is what makes an
 * OAuth connection last: vendor access tokens expire in an hour or less, and without this every
 * connection would silently stop working shortly after it was made.
 *
 * The new material is written under a fresh ref before the connection points at it, and the old ref
 * is deleted only afterwards, so a concurrent execution reads either the old credentials or the new
 * ones -- never a ref with nothing behind it.
 *
 * Concurrency: two simultaneous refreshes both succeed here, and with a vendor that rotates refresh
 * tokens the loser's token is already invalid. Serializing per connection needs a Durable Object;
 * until then a losing racer's next call refreshes again, and only a vendor that invalidates the
 * whole grant on reuse would force a reconnect.
 */
export async function refreshCredentials(
	deps: IntegrationDependencies,
	provider: IntegrationProvider,
	connection: IntegrationConnection,
	signal?: AbortSignal
): Promise<IntegrationResult<RefreshOutcome>> {
	const oauth = provider.oauth;
	if (!oauth) {
		return fail('authentication', 'Connection credentials have expired.');
	}

	let current: Readonly<Record<string, string>>;
	try {
		current = await deps.credentials.resolve(connection.credentialRef);
	} catch {
		await markError(deps, connection);
		return fail('authentication', 'Could not resolve credentials for this connection.');
	}

	const refreshToken = current[REFRESH_TOKEN_FIELD];
	if (!refreshToken) {
		// No refresh token means the grant cannot be renewed without the tenant consenting again.
		await markError(deps, connection);
		return fail('authentication', 'This connection has expired. Reconnect it to continue.');
	}

	const refreshed = await oauth.refresh(refreshToken, signal);
	if (!refreshed.ok) {
		// A rejected refresh token is terminal; a vendor outage is not, and must not demote a
		// connection that is still perfectly valid.
		if (refreshed.error.code === 'authentication') await markError(deps, connection);
		return refreshed;
	}

	const tokens = refreshed.value;
	const credentials: Record<string, string> = { [ACCESS_TOKEN_FIELD]: tokens.accessToken };
	// Vendors that rotate refresh tokens return a new one; those that do not expect the old to persist.
	credentials[REFRESH_TOKEN_FIELD] = tokens.refreshToken ?? refreshToken;

	const credentialRef = newCredentialRef();
	let updated: IntegrationConnection | null;
	try {
		await deps.credentials.store(credentialRef, credentials);
		updated = await deps.connections.updateStatus(connection.organizationId, connection.id, {
			status: 'active',
			credentialRef,
			expiresAt: tokens.expiresAt,
			refreshAfter: refreshAfterOf(tokens.expiresAt)
		});
	} catch {
		await deps.credentials.delete(credentialRef).catch(() => {});
		return fail('unavailable', 'Could not store refreshed credentials.', true);
	}
	if (!updated) {
		await deps.credentials.delete(credentialRef).catch(() => {});
		return fail('invalid-request', 'Unknown connection for this tenant.');
	}

	await deps.credentials.delete(connection.credentialRef).catch(() => {});
	return { ok: true, value: { connection: updated, credentials } };
}

async function markError(
	deps: IntegrationDependencies,
	connection: IntegrationConnection
): Promise<void> {
	if (connection.status === 'error') return;
	try {
		await deps.connections.updateStatus(connection.organizationId, connection.id, {
			status: 'error'
		});
	} catch {
		// The caller is already being told the connection needs attention; failing to persist that
		// must not change the answer.
	}
}

function fail(
	code: 'authentication' | 'invalid-request' | 'unavailable',
	message: string,
	retryable = false
): IntegrationResult<never> {
	return { ok: false, error: { code, message, retryable } };
}
