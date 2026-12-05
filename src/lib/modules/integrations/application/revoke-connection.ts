import type { IntegrationConnection } from '../domain/connection';
import type { IntegrationDependencies } from './dependencies';
import type { IntegrationResult } from '../domain/integration-result';

export type RevokeConnectionInput = {
	organizationId: string;
	connectionId: string;
};

/**
 * Revokes a connection: the credentials are destroyed and the row is kept as `revoked`. The row
 * stays because execution records reference it, and a disappearing connection would turn that
 * history into dangling ids. What must not survive is the secret material.
 *
 * Idempotent. Revoking an already-revoked connection succeeds without a second vault delete
 * mattering, which is what a retried form submission needs.
 */
export async function revokeConnection(
	deps: IntegrationDependencies,
	request: RevokeConnectionInput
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

	let updated: IntegrationConnection | null;
	try {
		// Status first: a row still marked active whose credentials are gone would fail every
		// execution with a confusing vault error instead of "this connection was revoked".
		updated = await deps.connections.updateStatus(request.organizationId, connection.id, {
			status: 'revoked',
			expiresAt: null,
			refreshAfter: null
		});
		await deps.credentials.delete(connection.credentialRef);
	} catch {
		return {
			ok: false,
			error: { code: 'unavailable', message: 'Could not revoke the connection.', retryable: true }
		};
	}
	if (!updated) {
		return {
			ok: false,
			error: {
				code: 'invalid-request',
				message: 'Unknown connection for this tenant.',
				retryable: false
			}
		};
	}

	return { ok: true, value: updated };
}
