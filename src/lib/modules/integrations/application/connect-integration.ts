import { newCredentialRef, type IntegrationConnection } from '../domain/connection';
import {
	isDirectCredentialAuth,
	missingCredentialFields,
	pickCredentials
} from '../domain/credential-fields';
import type { IntegrationDependencies } from './dependencies';
import type { IntegrationResult } from '../domain/integration-result';

export type ConnectIntegrationInput = {
	organizationId: string;
	/** The user performing the connect, recorded as `createdBy` for audit. */
	userId: string;
	providerId: string;
	/** What the tenant calls this account. Falls back to the provider's display name. */
	displayName?: string;
	/** Raw submission; only the fields the manifest declares are kept. */
	credentials: Readonly<Record<string, string>>;
};

/**
 * Connects one provider account for a tenant. The credentials are verified with the provider before
 * anything is stored, so a mistyped key fails here rather than at the first execution.
 *
 * This is the direct-credential path (API key today). OAuth connections need an authorization
 * redirect and a state-bound callback, which is a separate use case: this one deliberately refuses
 * an OAuth provider rather than pretending a form submission could complete that flow.
 *
 * Every failure leaves here as an `IntegrationResult`. Nothing throws.
 */
export async function connectIntegration(
	deps: IntegrationDependencies,
	request: ConnectIntegrationInput
): Promise<IntegrationResult<IntegrationConnection>> {
	let provider;
	try {
		provider = await deps.loadProvider(request.providerId);
	} catch {
		return {
			ok: false,
			error: {
				code: 'invalid-request',
				message: `Unknown integration provider: ${request.providerId}`,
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

	const connectionId = crypto.randomUUID();
	const credentials = pickCredentials(auth, request.credentials);

	// Verify before storing. The provider gets the credentials it would get during an execution, so
	// whatever it checks at execution time is checked here too.
	let verification: IntegrationResult<void>;
	try {
		verification = await provider.testConnection({
			organizationId: request.organizationId,
			connectionId,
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

	const now = new Date().toISOString();
	const credentialRef = newCredentialRef();
	const connection: IntegrationConnection = {
		id: connectionId,
		organizationId: request.organizationId,
		providerId: provider.manifest.id,
		externalAccountId: null,
		displayName: request.displayName?.trim() || provider.manifest.displayName,
		authMode: auth.type,
		credentialRef,
		grantedScopes: [],
		status: 'active',
		expiresAt: null,
		refreshAfter: null,
		createdBy: request.userId,
		createdAt: now,
		updatedAt: now
	};

	try {
		// Credentials first: a connection row pointing at a ref the vault never received would be an
		// active connection that cannot execute. The reverse -- material with no row -- is inert.
		await deps.credentials.store(credentialRef, credentials);
		await deps.connections.save(connection);
	} catch {
		// Best-effort cleanup so a failed save does not leave orphaned secret material behind.
		await deps.credentials.delete(credentialRef).catch(() => {});
		return {
			ok: false,
			error: { code: 'unavailable', message: 'Could not store the connection.', retryable: true }
		};
	}

	return { ok: true, value: connection };
}
