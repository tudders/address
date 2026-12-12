import { describe, expect, it, vi } from 'vitest';

import { connectIntegration } from './connect-integration';
import { defineIntegration } from '../domain/integration-manifest';
import { defineOperation } from '../domain/integration-operation';
import { listConnections } from './list-connections';
import { reconnectIntegration } from './reconnect-integration';
import { revokeConnection } from './revoke-connection';
import { testConnection } from './test-connection';
import type { ConnectionRepository, IntegrationConnection } from '../ports/connection-repository';
import type { CredentialVault } from '../ports/credential-vault';
import type { IntegrationDependencies } from './dependencies';
import type { IntegrationProvider } from '../ports/integration-provider';
import type { IntegrationResult } from '../domain/integration-result';

// Fake ports, not the in-memory adapters: application-layer tests depend on ports only, exactly as
// the use cases do.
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

const echo = defineOperation({
	id: 'echo.say',
	capability: 'data.read',
	summary: 'Echoes the message back.',
	input: {
		type: 'object',
		required: ['message'],
		additionalProperties: false,
		properties: { message: { type: 'string' } }
	},
	output: {
		type: 'object',
		required: ['message'],
		additionalProperties: false,
		properties: { message: { type: 'string' } }
	}
});

const apiKeyManifest = defineIntegration({
	id: 'faker',
	displayName: 'Faker',
	version: '1.0.0',
	contractVersion: 1,
	auth: { type: 'api-key', fields: ['key'] },
	capabilities: ['data.read'],
	operations: [echo],
	webhooks: false,
	polling: false
});

const oauthManifest = defineIntegration({
	id: 'oauthy',
	displayName: 'OAuthy',
	version: '1.0.0',
	contractVersion: 1,
	auth: { type: 'oauth2', flow: 'authorization-code', scopes: ['data.read'] },
	capabilities: ['data.read'],
	operations: [echo],
	webhooks: false,
	polling: false
});

// The provider only ever accepts one key, so "wrong key" is a real authentication failure rather
// than a stubbed boolean.
function createFakeProvider(
	manifest = apiKeyManifest,
	verify: (credentials: Readonly<Record<string, string>>) => IntegrationResult<void> = (
		credentials
	) =>
		credentials.key === 'good-key'
			? { ok: true, value: undefined }
			: { ok: false, error: { code: 'authentication', message: 'Bad key.', retryable: false } }
): IntegrationProvider {
	return {
		manifest,
		async testConnection(context) {
			return verify(context.credentials);
		},
		operations: {
			'echo.say': async (_context, input) => ({
				ok: true,
				value: { message: (input as { message: string }).message }
			})
		}
	};
}

function createDeps(provider: IntegrationProvider = createFakeProvider()) {
	const connections = fakeConnections();
	const credentials = fakeVault();
	const deps: IntegrationDependencies = {
		connections,
		credentials,
		loadProvider: vi.fn(async (providerId: string) => {
			if (providerId !== provider.manifest.id) throw new Error('Unknown provider');
			return provider;
		})
	};
	return { deps, connections, credentials };
}

const connectRequest = {
	organizationId: 'tenant-1',
	userId: 'user-1',
	providerId: 'faker',
	credentials: { key: 'good-key' }
};

describe('connectIntegration', () => {
	it('verifies credentials with the provider, then stores the connection', async () => {
		const { deps, connections, credentials } = createDeps();

		const result = await connectIntegration(deps, connectRequest);

		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.value.status).toBe('active');
		expect(result.value.providerId).toBe('faker');
		expect(result.value.displayName).toBe('Faker');
		expect(result.value.createdBy).toBe('user-1');
		expect(connections.rows).toHaveLength(1);
		await expect(credentials.resolve(result.value.credentialRef)).resolves.toEqual({
			key: 'good-key'
		});
	});

	it('stores nothing when the provider rejects the credentials', async () => {
		const { deps, connections, credentials } = createDeps();

		const result = await connectIntegration(deps, {
			...connectRequest,
			credentials: { key: 'wrong-key' }
		});

		expect(result).toEqual({
			ok: false,
			error: { code: 'authentication', message: 'Bad key.', retryable: false }
		});
		expect(connections.rows).toHaveLength(0);
		expect(credentials.refs).toHaveLength(0);
	});

	it('rejects a submission missing a declared credential field', async () => {
		const { deps, connections } = createDeps();

		const result = await connectIntegration(deps, { ...connectRequest, credentials: {} });

		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.error.code).toBe('invalid-request');
		expect(result.error.message).toContain('key');
		expect(connections.rows).toHaveLength(0);
	});

	it('refuses an OAuth provider, which needs an authorization redirect', async () => {
		const { deps } = createDeps(createFakeProvider(oauthManifest));

		const result = await connectIntegration(deps, {
			...connectRequest,
			providerId: 'oauthy',
			credentials: { key: 'good-key' }
		});

		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.error.code).toBe('invalid-request');
		expect(result.error.message).toContain('oauth2');
	});

	it('stores only the fields the manifest declares', async () => {
		const { deps, credentials } = createDeps();

		const result = await connectIntegration(deps, {
			...connectRequest,
			credentials: { key: 'good-key', note: 'not a credential' }
		});

		expect(result.ok).toBe(true);
		if (!result.ok) return;
		await expect(credentials.resolve(result.value.credentialRef)).resolves.toEqual({
			key: 'good-key'
		});
	});

	it('reports an unknown provider as an invalid request', async () => {
		const { deps } = createDeps();

		const result = await connectIntegration(deps, { ...connectRequest, providerId: 'nope' });

		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.error.code).toBe('invalid-request');
	});
});

describe('listConnections', () => {
	it('returns the connections a tenant owns without credential refs', async () => {
		const { deps } = createDeps();
		await connectIntegration(deps, connectRequest);

		const summaries = await listConnections(deps, { organizationId: 'tenant-1' });

		expect(summaries).toHaveLength(1);
		expect(summaries[0]).not.toHaveProperty('credentialRef');
		expect(summaries[0]).not.toHaveProperty('organizationId');
		expect(summaries[0].status).toBe('active');
	});

	it('does not return connections owned by another tenant', async () => {
		const { deps } = createDeps();
		await connectIntegration(deps, connectRequest);

		await expect(listConnections(deps, { organizationId: 'tenant-2' })).resolves.toEqual([]);
	});
});

describe('testConnection', () => {
	it('marks a connection with rejected credentials as needing attention', async () => {
		const provider = createFakeProvider();
		const { deps, connections } = createDeps(provider);
		const connected = await connectIntegration(deps, connectRequest);
		expect(connected.ok).toBe(true);
		if (!connected.ok) return;

		// The key stops working at the vendor.
		vi.spyOn(provider, 'testConnection').mockResolvedValue({
			ok: false,
			error: { code: 'authentication', message: 'Key revoked.', retryable: false }
		});

		const result = await testConnection(deps, {
			organizationId: 'tenant-1',
			connectionId: connected.value.id
		});

		expect(result.ok).toBe(false);
		const stored = await connections.findById('tenant-1', connected.value.id);
		expect(stored?.status).toBe('error');
	});

	it('leaves the status alone when the failure is not about the credentials', async () => {
		const provider = createFakeProvider();
		const { deps, connections } = createDeps(provider);
		const connected = await connectIntegration(deps, connectRequest);
		expect(connected.ok).toBe(true);
		if (!connected.ok) return;

		vi.spyOn(provider, 'testConnection').mockResolvedValue({
			ok: false,
			error: { code: 'rate-limited', message: 'Slow down.', retryable: true }
		});

		await testConnection(deps, { organizationId: 'tenant-1', connectionId: connected.value.id });

		const stored = await connections.findById('tenant-1', connected.value.id);
		expect(stored?.status).toBe('active');
	});

	it('refuses to test a connection belonging to another tenant', async () => {
		const { deps } = createDeps();
		const connected = await connectIntegration(deps, connectRequest);
		expect(connected.ok).toBe(true);
		if (!connected.ok) return;

		const result = await testConnection(deps, {
			organizationId: 'tenant-2',
			connectionId: connected.value.id
		});

		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.error.code).toBe('invalid-request');
	});
});

describe('revokeConnection', () => {
	it('destroys the credentials and keeps the row as revoked', async () => {
		const { deps, connections, credentials } = createDeps();
		const connected = await connectIntegration(deps, connectRequest);
		expect(connected.ok).toBe(true);
		if (!connected.ok) return;

		const result = await revokeConnection(deps, {
			organizationId: 'tenant-1',
			connectionId: connected.value.id
		});

		expect(result.ok).toBe(true);
		expect(credentials.refs).toHaveLength(0);
		const stored = await connections.findById('tenant-1', connected.value.id);
		expect(stored?.status).toBe('revoked');
	});

	it('is idempotent', async () => {
		const { deps } = createDeps();
		const connected = await connectIntegration(deps, connectRequest);
		expect(connected.ok).toBe(true);
		if (!connected.ok) return;

		const request = { organizationId: 'tenant-1', connectionId: connected.value.id };
		await revokeConnection(deps, request);

		await expect(revokeConnection(deps, request)).resolves.toMatchObject({ ok: true });
	});

	it('refuses to revoke a connection belonging to another tenant', async () => {
		const { deps, connections } = createDeps();
		const connected = await connectIntegration(deps, connectRequest);
		expect(connected.ok).toBe(true);
		if (!connected.ok) return;

		const result = await revokeConnection(deps, {
			organizationId: 'tenant-2',
			connectionId: connected.value.id
		});

		expect(result.ok).toBe(false);
		const stored = await connections.findById('tenant-1', connected.value.id);
		expect(stored?.status).toBe('active');
	});
});

describe('reconnectIntegration', () => {
	it('replaces the credentials under a new ref and reactivates the connection', async () => {
		const { deps, connections, credentials } = createDeps();
		const connected = await connectIntegration(deps, connectRequest);
		expect(connected.ok).toBe(true);
		if (!connected.ok) return;
		const originalRef = connected.value.credentialRef;

		await revokeConnection(deps, { organizationId: 'tenant-1', connectionId: connected.value.id });

		const result = await reconnectIntegration(deps, {
			organizationId: 'tenant-1',
			connectionId: connected.value.id,
			credentials: { key: 'good-key' }
		});

		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.value.id).toBe(connected.value.id);
		expect(result.value.status).toBe('active');
		expect(result.value.credentialRef).not.toBe(originalRef);
		expect(credentials.refs).toEqual([result.value.credentialRef]);
		const stored = await connections.findById('tenant-1', connected.value.id);
		expect(stored?.status).toBe('active');
	});

	it('keeps the old credentials when the new ones are rejected', async () => {
		const { deps, credentials } = createDeps();
		const connected = await connectIntegration(deps, connectRequest);
		expect(connected.ok).toBe(true);
		if (!connected.ok) return;

		const result = await reconnectIntegration(deps, {
			organizationId: 'tenant-1',
			connectionId: connected.value.id,
			credentials: { key: 'wrong-key' }
		});

		expect(result.ok).toBe(false);
		expect(credentials.refs).toEqual([connected.value.credentialRef]);
	});
});
