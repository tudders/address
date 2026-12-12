import { describe, expect, it, vi } from 'vitest';

import { completeAuthorization } from './complete-authorization';
import { defineIntegration } from '../domain/integration-manifest';
import { defineOperation } from '../domain/integration-operation';
import { executeOperation } from './execute-operation';
import { needsRefresh, refreshCredentials } from './refresh-credentials';
import { startAuthorization } from './start-authorization';
import type { ConnectionRepository, IntegrationConnection } from '../ports/connection-repository';
import type { CredentialVault } from '../ports/credential-vault';
import type { IntegrationDependencies } from './dependencies';
import type { IntegrationProvider } from '../ports/integration-provider';
import type { OAuthAuthorizationState, OAuthStateStore } from '../ports/oauth-state-store';
import type { OAuthClient, OAuthTokens } from '../ports/oauth-client';

function fakeConnections(): ConnectionRepository & {
	readonly rows: readonly IntegrationConnection[];
} {
	const store = new Map<string, IntegrationConnection>();
	return {
		get rows() {
			return [...store.values()];
		},
		async findById(organizationId, connectionId) {
			const row = store.get(connectionId);
			return row && row.organizationId === organizationId ? row : null;
		},
		async listByOrganisation(organizationId) {
			return [...store.values()].filter((row) => row.organizationId === organizationId);
		},
		async save(connection) {
			store.set(connection.id, connection);
		},
		async updateStatus(organizationId, connectionId, patch) {
			const row = store.get(connectionId);
			if (!row || row.organizationId !== organizationId) return null;
			const updated: IntegrationConnection = {
				...row,
				status: patch.status,
				credentialRef: patch.credentialRef ?? row.credentialRef,
				expiresAt: patch.expiresAt === undefined ? row.expiresAt : patch.expiresAt,
				refreshAfter: patch.refreshAfter === undefined ? row.refreshAfter : patch.refreshAfter,
				updatedAt: new Date().toISOString()
			};
			store.set(connectionId, updated);
			return updated;
		}
	};
}

function fakeVault(): CredentialVault & { readonly refs: readonly string[] } {
	const store = new Map<string, Readonly<Record<string, string>>>();
	return {
		get refs() {
			return [...store.keys()];
		},
		async store(credentialRef, credentials) {
			store.set(credentialRef, { ...credentials });
		},
		async resolve(credentialRef) {
			const credentials = store.get(credentialRef);
			if (!credentials) throw new Error(`No credentials for ref: ${credentialRef}`);
			return credentials;
		},
		async seal() {
			throw new Error('Not sealed in this test.');
		},
		async open() {
			throw new Error('Not sealed in this test.');
		},
		async delete(credentialRef) {
			store.delete(credentialRef);
		}
	};
}

/** Single-use by contract, exactly like the D1 adapter's DELETE ... RETURNING. */
function fakeStateStore(): OAuthStateStore & { readonly size: number } {
	const store = new Map<string, OAuthAuthorizationState>();
	return {
		get size() {
			return store.size;
		},
		async create(state) {
			store.set(state.state, state);
		},
		async consume(state) {
			const found = store.get(state);
			store.delete(state);
			if (!found) return null;
			return found.expiresAt > new Date().toISOString() ? found : null;
		}
	};
}

const manifest = defineIntegration({
	id: 'mock-saas',
	displayName: 'Mock SaaS',
	version: '1.0.0',
	contractVersion: 1,
	auth: { type: 'oauth2', flow: 'authorization-code', scopes: ['read'], fields: [] },
	capabilities: ['data.read'],
	operations: [
		defineOperation({
			id: 'profile.read',
			capability: 'data.read',
			summary: 'Read the profile.',
			input: { type: 'object', additionalProperties: false, properties: {} },
			output: {
				type: 'object',
				required: ['seenToken'],
				properties: { seenToken: { type: 'string' } }
			}
		})
	],
	webhooks: false,
	polling: false
});

function tokens(overrides: Partial<OAuthTokens> = {}): OAuthTokens {
	return {
		accessToken: 'access-1',
		refreshToken: 'refresh-1',
		expiresAt: new Date(Date.now() + 3600_000).toISOString(),
		scopes: ['read'],
		externalAccountId: 'acct-1',
		...overrides
	};
}

function createOAuth(overrides: Partial<OAuthClient> = {}): OAuthClient {
	return {
		usesPkce: true,
		async buildAuthorizationUrl({ redirectUri, state, codeVerifier }) {
			const url = new URL('https://vendor.test/authorize');
			url.searchParams.set('redirect_uri', redirectUri);
			url.searchParams.set('state', state);
			if (codeVerifier) url.searchParams.set('code_challenge', `challenge-of-${codeVerifier}`);
			return url.toString();
		},
		async exchangeCode() {
			return { ok: true, value: tokens() };
		},
		async refresh() {
			return { ok: true, value: tokens({ accessToken: 'access-2', refreshToken: 'refresh-2' }) };
		},
		...overrides
	};
}

function createDeps(oauth: OAuthClient = createOAuth()) {
	const connections = fakeConnections();
	const credentials = fakeVault();
	const oauthStates = fakeStateStore();
	const provider: IntegrationProvider = {
		manifest,
		oauth,
		async testConnection() {
			return { ok: true, value: undefined };
		},
		operations: {
			'profile.read': async (context) => ({
				ok: true,
				value: { seenToken: context.credentials.accessToken }
			})
		}
	};
	const deps: IntegrationDependencies = {
		connections,
		credentials,
		oauthStates,
		loadProvider: vi.fn(async () => provider)
	};
	return { deps, connections, credentials, oauthStates, provider };
}

const startRequest = {
	organizationId: 'tenant-1',
	userId: 'user-1',
	providerId: 'mock-saas',
	redirectUri: 'https://app.test/api/integrations/callback'
};

async function authorize(deps: IntegrationDependencies) {
	const started = await startAuthorization(deps, startRequest);
	if (!started.ok) throw new Error('authorization did not start');
	return started.value;
}

describe('startAuthorization', () => {
	it('returns the vendor URL and stores single-use state', async () => {
		const { deps, oauthStates } = createDeps();

		const started = await startAuthorization(deps, startRequest);

		expect(started.ok).toBe(true);
		if (!started.ok) return;
		const url = new URL(started.value.authorizationUrl);
		expect(url.searchParams.get('state')).toBe(started.value.state);
		expect(url.searchParams.get('redirect_uri')).toBe(startRequest.redirectUri);
		// PKCE: the challenge travels, the verifier stays server-side.
		expect(url.searchParams.get('code_challenge')).toMatch(/^challenge-of-/);
		expect(url.toString()).not.toContain('code_verifier');
		expect(oauthStates.size).toBe(1);
	});

	it('refuses a caller-supplied absolute redirect, which would be an open redirect', async () => {
		const { deps, oauthStates } = createDeps();

		const started = await startAuthorization(deps, {
			...startRequest,
			redirectPath: 'https://evil.test/steal'
		});

		expect(started.ok).toBe(true);
		if (!started.ok) return;
		const stored = await oauthStates.consume(started.value.state);
		expect(stored?.redirectPath).toBe('/app/integrations');
	});
});

describe('completeAuthorization', () => {
	it('exchanges the code and stores both tokens against a new connection', async () => {
		const { deps, connections, credentials } = createDeps();
		const { state } = await authorize(deps);

		const result = await completeAuthorization(deps, {
			code: 'code-1',
			state,
			redirectUri: startRequest.redirectUri
		});

		expect(result.ok).toBe(true);
		if (!result.ok) return;
		const connection = result.value.connection;
		expect(connection.status).toBe('active');
		expect(connection.authMode).toBe('oauth2');
		expect(connection.externalAccountId).toBe('acct-1');
		expect(connection.expiresAt).not.toBeNull();
		expect(connection.refreshAfter).not.toBeNull();
		expect(connections.rows).toHaveLength(1);
		await expect(credentials.resolve(connection.credentialRef)).resolves.toEqual({
			accessToken: 'access-1',
			refreshToken: 'refresh-1'
		});
	});

	it('accepts a code only once, so a replayed callback cannot connect twice', async () => {
		const { deps, connections } = createDeps();
		const { state } = await authorize(deps);
		const request = { code: 'code-1', state, redirectUri: startRequest.redirectUri };

		await completeAuthorization(deps, request);
		const replay = await completeAuthorization(deps, request);

		expect(replay.ok).toBe(false);
		if (replay.ok) return;
		expect(replay.error.code).toBe('invalid-request');
		expect(connections.rows).toHaveLength(1);
	});

	it('rejects a state it never issued', async () => {
		const { deps, connections } = createDeps();

		const result = await completeAuthorization(deps, {
			code: 'code-1',
			state: 'not-a-real-state',
			redirectUri: startRequest.redirectUri
		});

		expect(result.ok).toBe(false);
		expect(connections.rows).toHaveLength(0);
	});

	it('binds the connection to the tenant that started the authorization, not the caller', async () => {
		const { deps, connections } = createDeps();
		const { state } = await authorize(deps);

		await completeAuthorization(deps, {
			code: 'code-1',
			state,
			redirectUri: startRequest.redirectUri
		});

		expect(connections.rows[0].organizationId).toBe('tenant-1');
		expect(connections.rows[0].createdBy).toBe('user-1');
	});

	it('passes the stored PKCE verifier to the exchange', async () => {
		const exchangeCode = vi.fn(async () => ({ ok: true as const, value: tokens() }));
		const { deps } = createDeps(createOAuth({ exchangeCode }));
		const { state } = await authorize(deps);

		await completeAuthorization(deps, {
			code: 'code-1',
			state,
			redirectUri: startRequest.redirectUri
		});

		expect(exchangeCode).toHaveBeenCalledWith(
			'code-1',
			expect.objectContaining({ codeVerifier: expect.any(String) })
		);
	});

	it('re-authorizing an existing connection keeps its id and drops the old credentials', async () => {
		const { deps, connections, credentials } = createDeps();
		const first = await completeAuthorization(deps, {
			code: 'code-1',
			state: (await authorize(deps)).state,
			redirectUri: startRequest.redirectUri
		});
		expect(first.ok).toBe(true);
		if (!first.ok) return;

		const started = await startAuthorization(deps, {
			...startRequest,
			connectionId: first.value.connection.id
		});
		expect(started.ok).toBe(true);
		if (!started.ok) return;

		const again = await completeAuthorization(deps, {
			code: 'code-2',
			state: started.value.state,
			redirectUri: startRequest.redirectUri
		});

		expect(again.ok).toBe(true);
		if (!again.ok) return;
		expect(again.value.connection.id).toBe(first.value.connection.id);
		expect(connections.rows).toHaveLength(1);
		expect(credentials.refs).toEqual([again.value.connection.credentialRef]);
	});

	it('reports a vendor that rejects the code without storing anything', async () => {
		const { deps, connections, credentials } = createDeps(
			createOAuth({
				async exchangeCode() {
					return {
						ok: false,
						error: { code: 'authentication', message: 'invalid_grant', retryable: false }
					};
				}
			})
		);
		const { state } = await authorize(deps);

		const result = await completeAuthorization(deps, {
			code: 'stale-code',
			state,
			redirectUri: startRequest.redirectUri
		});

		expect(result.ok).toBe(false);
		expect(connections.rows).toHaveLength(0);
		expect(credentials.refs).toHaveLength(0);
	});
});

describe('token refresh', () => {
	async function connected(deps: IntegrationDependencies) {
		const result = await completeAuthorization(deps, {
			code: 'code-1',
			state: (await authorize(deps)).state,
			redirectUri: startRequest.redirectUri
		});
		if (!result.ok) throw new Error('connect failed');
		return result.value.connection;
	}

	it('is due once refreshAfter has passed', async () => {
		const { deps } = createDeps();
		const connection = await connected(deps);

		expect(needsRefresh(connection)).toBe(false);
		expect(needsRefresh(connection, new Date(Date.now() + 3600_000))).toBe(true);
	});

	it('swaps in a new access token and discards the old credential ref', async () => {
		const { deps, credentials, provider } = createDeps();
		const connection = await connected(deps);
		const originalRef = connection.credentialRef;

		const result = await refreshCredentials(deps, provider, connection);

		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.value.credentials.accessToken).toBe('access-2');
		expect(result.value.connection.credentialRef).not.toBe(originalRef);
		expect(credentials.refs).toEqual([result.value.connection.credentialRef]);
	});

	it('keeps the existing refresh token when the vendor does not rotate it', async () => {
		const { deps, provider } = createDeps(
			createOAuth({
				async refresh() {
					return { ok: true, value: tokens({ accessToken: 'access-2', refreshToken: null }) };
				}
			})
		);
		const connection = await connected(deps);

		const result = await refreshCredentials(deps, provider, connection);

		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.value.credentials.refreshToken).toBe('refresh-1');
	});

	it('marks the connection as needing attention when the refresh token is rejected', async () => {
		const { deps, connections, provider } = createDeps(
			createOAuth({
				async refresh() {
					return {
						ok: false,
						error: { code: 'authentication', message: 'invalid_grant', retryable: false }
					};
				}
			})
		);
		const connection = await connected(deps);

		const result = await refreshCredentials(deps, provider, connection);

		expect(result.ok).toBe(false);
		const stored = await connections.findById('tenant-1', connection.id);
		expect(stored?.status).toBe('error');
	});

	it('does not demote a valid connection when the vendor is merely unavailable', async () => {
		const { deps, connections, provider } = createDeps(
			createOAuth({
				async refresh() {
					return {
						ok: false,
						error: { code: 'unavailable', message: 'gateway down', retryable: true }
					};
				}
			})
		);
		const connection = await connected(deps);

		await refreshCredentials(deps, provider, connection);

		const stored = await connections.findById('tenant-1', connection.id);
		expect(stored?.status).toBe('active');
	});

	it('refreshes automatically during execute, so an expiring connection still works', async () => {
		const { deps, connections } = createDeps();
		const connection = await connected(deps);
		// The access token has lapsed since it was stored.
		await connections.updateStatus('tenant-1', connection.id, {
			status: 'active',
			refreshAfter: new Date(Date.now() - 1000).toISOString()
		});

		const result = await executeOperation(deps, {
			organizationId: 'tenant-1',
			connectionId: connection.id,
			operationId: 'profile.read',
			input: {}
		});

		// The operation ran with the token minted by the refresh, not the stale one.
		expect(result).toEqual({ ok: true, value: { seenToken: 'access-2' } });
	});
});
