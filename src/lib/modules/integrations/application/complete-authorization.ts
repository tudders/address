import { newCredentialRef, type IntegrationConnection } from '../domain/connection';
import { ACCESS_TOKEN_FIELD, REFRESH_TOKEN_FIELD } from '../domain/integration-descriptor';
import type { IntegrationDependencies } from './dependencies';
import type { IntegrationResult } from '../domain/integration-result';

export type CompleteAuthorizationInput = {
	/** The `code` the vendor put on the callback. */
	code: string;
	/** The `state` the vendor echoed back. */
	state: string;
	/** Must be byte-identical to the one sent to the authorize endpoint. */
	redirectUri: string;
};

export type CompletedAuthorization = {
	connection: IntegrationConnection;
	/** Where to send the tenant next, as recorded when the authorization started. */
	redirectPath: string;
};

/**
 * Step two: the vendor has sent the tenant back with a code. This consumes the state, exchanges the
 * code for tokens, and stores the connection.
 *
 * The state is consumed *before* the exchange and is single-use, so a replayed callback -- the same
 * URL opened twice, or a code leaked from a browser history -- finds no state and stops here. The
 * tenant and user are read from that stored state rather than from the request, so a callback
 * cannot create a connection for anyone else.
 */
export async function completeAuthorization(
	deps: IntegrationDependencies,
	request: CompleteAuthorizationInput
): Promise<IntegrationResult<CompletedAuthorization>> {
	if (!deps.oauthStates) {
		return failure('provider-error', 'This deployment has no OAuth state store configured.');
	}

	let stored;
	try {
		stored = await deps.oauthStates.consume(request.state);
	} catch {
		return failure('unavailable', 'Could not verify the authorization.', true);
	}
	if (!stored) {
		return failure(
			'invalid-request',
			'This authorization link has expired or was already used. Start the connection again.'
		);
	}

	let provider;
	try {
		provider = await deps.loadProvider(stored.providerId);
	} catch {
		return failure('provider-error', `Provider ${stored.providerId} could not be loaded.`);
	}
	const oauth = provider.oauth;
	if (!oauth) {
		return failure(
			'invalid-request',
			`${provider.manifest.displayName} does not use an authorization redirect.`
		);
	}

	const exchanged = await oauth.exchangeCode(request.code, {
		redirectUri: request.redirectUri,
		state: stored.state,
		codeVerifier: stored.codeVerifier ?? undefined
	});
	if (!exchanged.ok) return exchanged;
	const tokens = exchanged.value;

	// A vendor that returns no refresh token gives an access token that simply expires. Recording
	// that here means `execute` can say "reconnect" instead of failing with a bare 401 later.
	const credentials: Record<string, string> = { [ACCESS_TOKEN_FIELD]: tokens.accessToken };
	if (tokens.refreshToken) credentials[REFRESH_TOKEN_FIELD] = tokens.refreshToken;

	const credentialRef = newCredentialRef();
	const now = new Date().toISOString();
	const existing = stored.connectionId
		? await deps.connections.findById(stored.organizationId, stored.connectionId).catch(() => null)
		: null;

	try {
		await deps.credentials.store(credentialRef, credentials);
	} catch {
		return failure('unavailable', 'Could not store the connection credentials.', true);
	}

	// Reconnecting keeps the connection id, so product code holding it keeps working.
	if (existing) {
		let updated: IntegrationConnection | null;
		try {
			updated = await deps.connections.updateStatus(stored.organizationId, existing.id, {
				status: 'active',
				credentialRef,
				expiresAt: tokens.expiresAt,
				refreshAfter: refreshAfterOf(tokens.expiresAt)
			});
		} catch {
			await deps.credentials.delete(credentialRef).catch(() => {});
			return failure('unavailable', 'Could not store the connection.', true);
		}
		if (!updated) {
			await deps.credentials.delete(credentialRef).catch(() => {});
			return failure('invalid-request', 'Unknown connection for this tenant.');
		}
		await deps.credentials.delete(existing.credentialRef).catch(() => {});
		return { ok: true, value: { connection: updated, redirectPath: stored.redirectPath } };
	}

	const connection: IntegrationConnection = {
		id: crypto.randomUUID(),
		organizationId: stored.organizationId,
		providerId: provider.manifest.id,
		externalAccountId: tokens.externalAccountId,
		displayName: provider.manifest.displayName,
		authMode: 'oauth2',
		credentialRef,
		grantedScopes: tokens.scopes,
		status: 'active',
		expiresAt: tokens.expiresAt,
		refreshAfter: refreshAfterOf(tokens.expiresAt),
		createdBy: stored.userId,
		createdAt: now,
		updatedAt: now
	};

	try {
		await deps.connections.save(connection);
	} catch {
		await deps.credentials.delete(credentialRef).catch(() => {});
		return failure('unavailable', 'Could not store the connection.', true);
	}

	return { ok: true, value: { connection, redirectPath: stored.redirectPath } };
}

/**
 * Refresh a minute before the token actually expires. A token that lapses mid-flight costs a failed
 * call and a retry; refreshing slightly early costs nothing.
 */
export function refreshAfterOf(expiresAt: string | null): string | null {
	if (!expiresAt) return null;
	const expiry = new Date(expiresAt).getTime();
	if (!Number.isFinite(expiry)) return null;
	return new Date(expiry - 60_000).toISOString();
}

function failure(
	code: 'invalid-request' | 'provider-error' | 'unavailable',
	message: string,
	retryable = false
): IntegrationResult<never> {
	return { ok: false, error: { code, message, retryable } };
}
