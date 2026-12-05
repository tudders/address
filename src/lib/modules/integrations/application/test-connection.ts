import type { IntegrationConnection } from '../domain/connection';
import type { IntegrationDependencies } from './dependencies';
import type { IntegrationResult } from '../domain/integration-result';

export type TestConnectionInput = {
	organizationId: string;
	connectionId: string;
};

/**
 * Asks the provider whether a stored connection still works, and writes the answer back to the
 * connection's status. This is what turns "the tenant's key was revoked at the vendor" into a
 * connection the UI can show as needing attention, instead of a surprise at the next execution.
 *
 * A revoked connection is not retested: its credentials are gone by definition.
 */
export async function testConnection(
	deps: IntegrationDependencies,
	request: TestConnectionInput
): Promise<IntegrationResult<IntegrationConnection>> {
	let connection: IntegrationConnection | null;
	try {
		connection = await deps.connections.findById(request.organizationId, request.connectionId);
	} catch {
		return {
			ok: false,
			error: { code: 'unavailable', message: 'Could not load the connection.', retryable: true }
		};
	}
	if (!connection) {
		return {
			ok: false,
			error: {
				code: 'invalid-request',
				message: 'Unknown connection for this tenant.',
				retryable: false
			}
		};
	}
	if (connection.status === 'revoked') {
		return {
			ok: false,
			error: {
				code: 'authentication',
				message: 'Connection has been revoked. Reconnect it to use it again.',
				retryable: false
			}
		};
	}

	let provider;
	try {
		provider = await deps.loadProvider(connection.providerId);
	} catch {
		return {
			ok: false,
			error: {
				code: 'provider-error',
				message: `Provider ${connection.providerId} could not be loaded.`,
				retryable: false
			}
		};
	}

	let credentials: Readonly<Record<string, string>>;
	try {
		credentials = await deps.credentials.resolve(connection.credentialRef);
	} catch {
		// A ref the vault cannot resolve is not a transient fault: the material is gone, and the
		// connection needs reconnecting. The message is fixed so nothing about storage reaches the UI.
		await markStatus(deps, connection, 'error');
		return {
			ok: false,
			error: {
				code: 'authentication',
				message: 'Could not resolve credentials for this connection.',
				retryable: false
			}
		};
	}

	let verification: IntegrationResult<void>;
	try {
		verification = await provider.testConnection({
			organizationId: request.organizationId,
			connectionId: connection.id,
			credentials
		});
	} catch (error) {
		return {
			ok: false,
			error: {
				code: 'provider-error',
				message: error instanceof Error ? error.message : 'Provider threw a non-Error value.',
				retryable: false
			}
		};
	}

	if (!verification.ok) {
		// Only an authentication failure says something about the connection. A rate limit or a
		// provider outage is about the moment, and must not demote a connection that is still valid.
		if (verification.error.code === 'authentication') {
			await markStatus(deps, connection, 'error');
		}
		return verification;
	}

	const updated = await markStatus(deps, connection, 'active');
	return { ok: true, value: updated ?? { ...connection, status: 'active' } };
}

async function markStatus(
	deps: IntegrationDependencies,
	connection: IntegrationConnection,
	status: IntegrationConnection['status']
): Promise<IntegrationConnection | null> {
	if (connection.status === status) return connection;
	try {
		return await deps.connections.updateStatus(connection.organizationId, connection.id, {
			status
		});
	} catch {
		// The test itself already produced an answer; failing to persist the new status must not
		// change what the caller is told.
		return null;
	}
}
