import { newCredentialRef, type IntegrationConnection } from '../domain/connection';
import {
	isDirectCredentialAuth,
	missingCredentialFields,
	pickCredentials
} from '../domain/credential-fields';
import type { IntegrationDependencies } from './dependencies';
import type { IntegrationResult } from '../domain/integration-result';

export type ReconnectIntegrationInput = {
	organizationId: string;
	connectionId: string;
	credentials: Readonly<Record<string, string>>;
};

/**
 * Replaces the credentials behind an existing connection and returns it to `active`. This is how a
 * rotated or revoked key is repaired without the tenant losing the connection id -- product code
 * holding that id keeps working.
 *
 * The new material is written under a fresh ref and the old ref is deleted only after the row points
 * at the new one, so an execution running concurrently either reads the old material or the new,
 * never a ref with nothing behind it.
 */
export async function reconnectIntegration(
	deps: IntegrationDependencies,
	request: ReconnectIntegrationInput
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

	const { auth } = provider.manifest;
	if (!isDirectCredentialAuth(auth)) {
		return {
			ok: false,
			error: {
				code: 'invalid-request',
				message: `${provider.manifest.displayName} uses ${auth.type} authorization, which this flow cannot complete.`,
				retryable: false
			}
		};
	}

	const missing = missingCredentialFields(auth, request.credentials);
	if (missing.length > 0) {
		return {
			ok: false,
			error: {
				code: 'invalid-request',
				message: `Missing credential ${missing.length === 1 ? 'field' : 'fields'}: ${missing.join(', ')}.`,
				retryable: false
			}
		};
	}

	const credentials = pickCredentials(auth, request.credentials);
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
	if (!verification.ok) return verification;

	const previousRef = connection.credentialRef;
	const credentialRef = newCredentialRef();
	let updated: IntegrationConnection | null;
	try {
		await deps.credentials.store(credentialRef, credentials);
		updated = await deps.connections.updateStatus(request.organizationId, connection.id, {
			status: 'active',
			credentialRef,
			expiresAt: null,
			refreshAfter: null
		});
	} catch {
		await deps.credentials.delete(credentialRef).catch(() => {});
		return {
			ok: false,
			error: { code: 'unavailable', message: 'Could not store the connection.', retryable: true }
		};
	}
	if (!updated) {
		await deps.credentials.delete(credentialRef).catch(() => {});
		return {
			ok: false,
			error: {
				code: 'invalid-request',
				message: 'Unknown connection for this tenant.',
				retryable: false
			}
		};
	}

	await deps.credentials.delete(previousRef).catch(() => {});
	return { ok: true, value: updated };
}
