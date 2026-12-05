import type { DescriptorAuth } from '../../domain/integration-descriptor';
import type { IntegrationResult } from '../../domain/integration-result';
import type { OAuthClient, OAuthTokens } from '../../ports/oauth-client';

// The authorization-code flow as HubSpot, Xero, Google, and most SaaS vendors implement it, driven
// by a descriptor. The app's client id and secret are read from Worker secrets here and never leave
// this file: they are the operator's registration with the vendor, shared by every tenant, and are
// not part of any connection record.

export type AuthorizationCodeAuth = Extract<DescriptorAuth, { type: 'oauth2-authorization-code' }>;

export type OAuthAppCredentials = {
	clientId: string;
	clientSecret: string;
};

export function createDeclarativeOAuthClient(
	auth: AuthorizationCodeAuth,
	app: OAuthAppCredentials
): OAuthClient {
	const usesPkce = auth.pkce !== false;

	return {
		usesPkce,

		async buildAuthorizationUrl({ redirectUri, state, codeVerifier }) {
			const url = new URL(auth.authorizationUrl);
			url.searchParams.set('response_type', 'code');
			url.searchParams.set('client_id', app.clientId);
			url.searchParams.set('redirect_uri', redirectUri);
			url.searchParams.set('state', state);
			if (auth.scopes.length > 0) url.searchParams.set('scope', auth.scopes.join(' '));
			if (usesPkce && codeVerifier) {
				// S256 only; `plain` defeats the point of PKCE.
				url.searchParams.set('code_challenge', await codeChallengeOf(codeVerifier));
				url.searchParams.set('code_challenge_method', 'S256');
			}
			return url.toString();
		},

		async exchangeCode(code, request, signal) {
			const form = new URLSearchParams({
				grant_type: 'authorization_code',
				code,
				redirect_uri: request.redirectUri,
				client_id: app.clientId,
				client_secret: app.clientSecret
			});
			if (usesPkce && request.codeVerifier) form.set('code_verifier', request.codeVerifier);
			return requestTokens(auth, form, signal);
		},

		async refresh(refreshToken, signal) {
			const form = new URLSearchParams({
				grant_type: 'refresh_token',
				refresh_token: refreshToken,
				client_id: app.clientId,
				client_secret: app.clientSecret
			});
			return requestTokens(auth, form, signal);
		}
	};
}

async function requestTokens(
	auth: AuthorizationCodeAuth,
	form: URLSearchParams,
	signal?: AbortSignal
): Promise<IntegrationResult<OAuthTokens>> {
	let response: Response;
	try {
		response = await fetch(auth.tokenUrl, {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
			body: form,
			signal
		});
	} catch (error) {
		return {
			ok: false,
			error: {
				code: 'unavailable',
				message: error instanceof Error ? error.message : 'Token request failed.',
				retryable: true
			}
		};
	}

	if (!response.ok) {
		// The vendor's error body is not surfaced: it echoes the client id and sometimes the code, and
		// a rejected exchange only ever means "authorize again".
		if (response.status >= 500) {
			return {
				ok: false,
				error: {
					code: 'unavailable',
					message: 'Authorization server is unavailable.',
					retryable: true
				}
			};
		}
		return {
			ok: false,
			error: {
				code: 'authentication',
				message: 'Authorization server rejected the request. Reconnect this integration.',
				retryable: false
			}
		};
	}

	let payload: Record<string, unknown>;
	try {
		payload = (await response.json()) as Record<string, unknown>;
	} catch {
		return {
			ok: false,
			error: {
				code: 'provider-error',
				message: 'Authorization server returned a body that is not JSON.',
				retryable: false
			}
		};
	}

	const accessToken = payload.access_token;
	if (typeof accessToken !== 'string' || !accessToken) {
		return {
			ok: false,
			error: {
				code: 'provider-error',
				message: 'Authorization server returned no access token.',
				retryable: false
			}
		};
	}

	const expiresIn = Number(payload.expires_in);
	const scope = payload.scope;
	return {
		ok: true,
		value: {
			accessToken,
			refreshToken: typeof payload.refresh_token === 'string' ? payload.refresh_token : null,
			expiresAt:
				Number.isFinite(expiresIn) && expiresIn > 0
					? new Date(Date.now() + expiresIn * 1000).toISOString()
					: null,
			scopes: typeof scope === 'string' ? scope.split(/\s+/).filter(Boolean) : auth.scopes,
			externalAccountId: auth.accountIdPath ? readPath(payload, auth.accountIdPath) : null
		}
	};
}

/** Reads a dotted path out of a token response, e.g. HubSpot's `hub_id`. */
function readPath(payload: Record<string, unknown>, path: string): string | null {
	let current: unknown = payload;
	for (const segment of path.split('.')) {
		if (typeof current !== 'object' || current === null) return null;
		current = (current as Record<string, unknown>)[segment];
	}
	if (typeof current === 'string') return current;
	return typeof current === 'number' ? String(current) : null;
}

/** PKCE S256 challenge, per RFC 7636. */
async function codeChallengeOf(verifier: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
	return base64Url(new Uint8Array(digest));
}

function base64Url(bytes: Uint8Array): string {
	let binary = '';
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
