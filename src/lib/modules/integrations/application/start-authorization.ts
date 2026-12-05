import type { IntegrationDependencies } from './dependencies';
import type { IntegrationResult } from '../domain/integration-result';

export type StartAuthorizationInput = {
	organizationId: string;
	userId: string;
	providerId: string;
	/** The app's registered redirect URI. Must be byte-identical at the exchange. */
	redirectUri: string;
	/** Where to send the tenant after the callback. App-relative. */
	redirectPath?: string;
	/** Set to re-authorize an existing connection instead of creating a second one. */
	connectionId?: string;
};

/** How long a tenant has to finish consenting at the vendor. */
const STATE_TTL_MS = 10 * 60 * 1000;

/**
 * Step one of the authorization-code flow: mint a single-use state, remember everything the callback
 * will need to trust, and return the vendor URL to send the tenant to.
 *
 * The PKCE verifier is generated here and stored server-side. It never goes through the browser --
 * only its SHA-256 challenge does, which is the whole point of PKCE.
 */
export async function startAuthorization(
	deps: IntegrationDependencies,
	request: StartAuthorizationInput
): Promise<IntegrationResult<{ authorizationUrl: string; state: string }>> {
	if (!deps.oauthStates) {
		return {
			ok: false,
			error: {
				code: 'provider-error',
				message: 'This deployment has no OAuth state store configured.',
				retryable: false
			}
		};
	}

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

	const oauth = provider.oauth;
	if (!oauth) {
		// Two different situations, and an operator needs to be able to tell them apart: a provider
		// that never redirects, versus one whose client id and secret have not been set.
		const declaresRedirect =
			provider.manifest.auth.type === 'oauth2' &&
			provider.manifest.auth.flow === 'authorization-code';
		return {
			ok: false,
			error: {
				code: declaresRedirect ? 'provider-error' : 'invalid-request',
				message: declaresRedirect
					? `${provider.manifest.displayName} is not configured in this deployment: set its client id and client secret.`
					: `${provider.manifest.displayName} does not use an authorization redirect.`,
				retryable: false
			}
		};
	}

	// A caller-supplied destination is the classic open-redirect hole, so only an app-relative path
	// is ever stored.
	const redirectPath = safeRedirectPath(request.redirectPath);
	const state = crypto.randomUUID();
	const codeVerifier = oauth.usesPkce ? createCodeVerifier() : null;
	const now = new Date();

	try {
		await deps.oauthStates.create({
			state,
			organizationId: request.organizationId,
			userId: request.userId,
			providerId: request.providerId,
			codeVerifier,
			redirectPath,
			connectionId: request.connectionId ?? null,
			createdAt: now.toISOString(),
			expiresAt: new Date(now.getTime() + STATE_TTL_MS).toISOString()
		});
	} catch {
		return {
			ok: false,
			error: {
				code: 'unavailable',
				message: 'Could not start the authorization.',
				retryable: true
			}
		};
	}

	const authorizationUrl = await oauth.buildAuthorizationUrl({
		redirectUri: request.redirectUri,
		state,
		codeVerifier: codeVerifier ?? undefined
	});

	return { ok: true, value: { authorizationUrl, state } };
}

function safeRedirectPath(candidate: string | undefined): string {
	if (!candidate) return '/app/integrations';
	// A leading `//` is a protocol-relative URL, which browsers treat as absolute.
	return candidate.startsWith('/') && !candidate.startsWith('//') ? candidate : '/app/integrations';
}

/** RFC 7636 code verifier: 43-128 characters from the unreserved set. */
function createCodeVerifier(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(32));
	let binary = '';
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
