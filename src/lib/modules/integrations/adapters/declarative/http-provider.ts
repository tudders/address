import { createDeclarativeOAuthClient, type OAuthAppCredentials } from './oauth-client';
import {
	ACCESS_TOKEN_FIELD,
	credentialFieldsOf,
	placementOf,
	toManifest,
	type CredentialPlacement,
	type DescriptorAuth,
	type DescriptorOperation,
	type IntegrationDescriptor
} from '../../domain/integration-descriptor';
import type { IntegrationFailure, IntegrationResult } from '../../domain/integration-result';
import type { IntegrationProvider } from '../../ports/integration-provider';

// One adapter that serves every JSON-declared integration. The descriptor says which HTTP request an
// operation is and how the credential is presented; this turns that into a provider the executor
// cannot distinguish from a hand-written one.
//
// Everything vendor-shaped stays behind this boundary: `fetch`, status codes, and token exchanges
// never leak past the `IntegrationResult` it returns.

export function createDeclarativeProvider(
	descriptor: IntegrationDescriptor,
	/**
	 * The app's OAuth registration for this vendor, when the descriptor uses the authorization-code
	 * flow. Supplied by composition from Worker secrets: the descriptor names the env keys, and the
	 * values never reach the catalog, a connection record, or a log.
	 */
	oauthApp?: OAuthAppCredentials
): IntegrationProvider {
	const manifest = toManifest(descriptor);
	const operations = new Map(descriptor.operations.map((operation) => [operation.id, operation]));
	const oauth =
		descriptor.auth.type === 'oauth2-authorization-code' && oauthApp
			? createDeclarativeOAuthClient(descriptor.auth, oauthApp)
			: undefined;

	return {
		manifest,
		...(oauth ? { oauth } : {}),

		async testConnection(context) {
			// A client-credentials exchange is a real check: wrong credentials fail here, at connect
			// time, instead of at the first execution.
			if (descriptor.auth.type === 'oauth2-client-credentials') {
				const token = await resolveToken(descriptor.auth, context.credentials, context.signal);
				return token.ok ? { ok: true, value: undefined } : token;
			}

			// An authorization-code connection holds a token the vendor already issued, so the check is
			// that it is present. Whether it is still accepted is what `refreshCredentials` answers.
			if (descriptor.auth.type === 'oauth2-authorization-code') {
				return context.credentials[ACCESS_TOKEN_FIELD]
					? { ok: true, value: undefined }
					: authFailure('Connection has no access token. Reconnect this integration.');
			}

			// An API key has nothing to exchange, so the check is that the declared fields are present:
			// probing an endpoint would mean guessing which one is safe to call.
			const missing = credentialFieldsOf(descriptor.auth).filter(
				(field) => !context.credentials[field]
			);
			return missing.length === 0
				? { ok: true, value: undefined }
				: authFailure(`Connection is missing its ${missing.join(', ')} credential.`);
		},

		operations: Object.fromEntries(
			descriptor.operations.map((operation) => [
				operation.id,
				async (context, input) => {
					const definition = operations.get(operation.id);
					if (!definition) return providerFailure(`Unknown operation: ${operation.id}`);
					return runRequest(descriptor, definition, context.credentials, input, context.signal);
				}
			])
		)
	};
}

async function runRequest(
	descriptor: IntegrationDescriptor,
	operation: DescriptorOperation,
	credentials: Readonly<Record<string, string>>,
	input: unknown,
	signal?: AbortSignal
): Promise<IntegrationResult<unknown>> {
	const secret = await resolveSecret(descriptor.auth, credentials, signal);
	if (!secret.ok) return secret;

	const values = (input ?? {}) as Record<string, unknown>;
	let url: URL;
	try {
		url = buildUrl(descriptor.baseUrl, operation, values);
	} catch (error) {
		return {
			ok: false,
			error: {
				code: 'invalid-request',
				message: error instanceof Error ? error.message : 'Could not build the request URL.',
				retryable: false
			}
		};
	}

	const placement = placementOf(descriptor.auth);
	const headers: Record<string, string> = { accept: 'application/json' };
	applyCredential(placement, secret.value, headers, url);

	let body: string | undefined;
	if (operation.request.body && operation.request.body.length > 0) {
		body = JSON.stringify(pick(values, operation.request.body));
		headers['content-type'] = 'application/json';
	}

	let response: Response;
	try {
		response = await fetch(url, { method: operation.request.method, headers, body, signal });
	} catch (error) {
		// A transport failure is the one case worth retrying: the request may never have arrived.
		return {
			ok: false,
			error: {
				code: 'unavailable',
				message: error instanceof Error ? error.message : 'Request failed.',
				retryable: true
			}
		};
	}

	if (!response.ok) return { ok: false, error: toFailure(response, await safeText(response)) };

	try {
		return { ok: true, value: await response.json() };
	} catch {
		return providerFailure('Provider returned a body that is not JSON.');
	}
}

/** The value that ends up on the request: an API key as given, or a freshly minted access token. */
async function resolveSecret(
	auth: DescriptorAuth,
	credentials: Readonly<Record<string, string>>,
	signal?: AbortSignal
): Promise<IntegrationResult<string>> {
	if (auth.type === 'oauth2-authorization-code') {
		// The stored access token, kept current by the executor's refresh step. Nothing is exchanged
		// here: a token that has lapsed is the lifecycle's problem, not the request's.
		const accessToken = credentials[ACCESS_TOKEN_FIELD];
		return accessToken
			? { ok: true, value: accessToken }
			: authFailure('Connection has no access token. Reconnect this integration.');
	}
	if (auth.type === 'api-key') {
		const field = credentialFieldsOf(auth)[0];
		const value = field ? credentials[field] : undefined;
		return value
			? { ok: true, value }
			: authFailure(`Connection is missing its ${field ?? 'api key'} credential.`);
	}
	return resolveToken(auth, credentials, signal);
}

/**
 * Client-credentials token exchange, performed per call. No token is cached: a cache would have to
 * outlive the request to be worth anything, and shared mutable token state needs serialized refresh
 * to be correct -- a per-connection Durable Object, not a module-level map. The extra round trip is
 * the honest cost until that exists.
 */
async function resolveToken(
	auth: Extract<DescriptorAuth, { type: 'oauth2-client-credentials' }>,
	credentials: Readonly<Record<string, string>>,
	signal?: AbortSignal
): Promise<IntegrationResult<string>> {
	const [idField, secretField] = credentialFieldsOf(auth);
	const clientId = idField ? credentials[idField] : undefined;
	const clientSecret = secretField ? credentials[secretField] : undefined;
	if (!clientId || !clientSecret) {
		return authFailure('Connection is missing its client credentials.');
	}

	const form = new URLSearchParams({
		grant_type: 'client_credentials',
		client_id: clientId,
		client_secret: clientSecret
	});
	if (auth.scope) form.set('scope', auth.scope);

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
		// The token endpoint's own body is not surfaced: it routinely echoes the client id back, and a
		// rejected exchange only ever means the credentials are wrong.
		return response.status >= 500
			? {
					ok: false,
					error: {
						code: 'unavailable',
						message: 'Authorization server is unavailable.',
						retryable: true
					}
				}
			: authFailure('Authorization server rejected these client credentials.');
	}

	let payload: unknown;
	try {
		payload = await response.json();
	} catch {
		return providerFailure('Authorization server returned a body that is not JSON.');
	}

	const token = (payload as { access_token?: unknown }).access_token;
	return typeof token === 'string' && token
		? { ok: true, value: token }
		: providerFailure('Authorization server returned no access token.');
}

function buildUrl(
	baseUrl: string,
	operation: DescriptorOperation,
	values: Record<string, unknown>
): URL {
	const path = operation.request.path.replace(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/g, (_match, name) => {
		const value = values[name];
		if (value === undefined || value === null || value === '') {
			throw new Error(`Missing path parameter: ${name}`);
		}
		return encodeURIComponent(String(value));
	});

	const url = new URL(path.replace(/^\//, ''), baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`);
	for (const name of operation.request.query ?? []) {
		const value = values[name];
		if (value !== undefined && value !== null) url.searchParams.set(name, String(value));
	}
	return url;
}

function applyCredential(
	placement: CredentialPlacement,
	secret: string,
	headers: Record<string, string>,
	url: URL
): void {
	const value = `${placement.prefix ?? ''}${secret}`;
	if (placement.in === 'header') headers[placement.name] = value;
	else url.searchParams.set(placement.name, value);
}

function pick(values: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
	return Object.fromEntries(
		keys.filter((key) => values[key] !== undefined).map((key) => [key, values[key]])
	);
}

function toFailure(response: Response, detail: string): IntegrationFailure {
	const message = detail.slice(0, 200) || response.statusText || `HTTP ${response.status}`;
	if (response.status === 401 || response.status === 403) {
		return { code: 'authentication', message, retryable: false };
	}
	if (response.status === 429) {
		const retryAfter = Number(response.headers.get('retry-after'));
		return {
			code: 'rate-limited',
			message,
			retryable: true,
			...(Number.isFinite(retryAfter) && retryAfter > 0 ? { retryAfterSeconds: retryAfter } : {})
		};
	}
	if (response.status >= 500) return { code: 'unavailable', message, retryable: true };
	return { code: 'invalid-request', message, retryable: false };
}

async function safeText(response: Response): Promise<string> {
	try {
		return await response.text();
	} catch {
		return '';
	}
}

function authFailure(message: string): IntegrationResult<never> {
	return { ok: false, error: { code: 'authentication', message, retryable: false } };
}

function providerFailure(message: string): IntegrationResult<never> {
	return { ok: false, error: { code: 'provider-error', message, retryable: false } };
}
