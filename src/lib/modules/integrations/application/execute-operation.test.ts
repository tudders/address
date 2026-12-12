import { describe, expect, it, vi } from 'vitest';

import { executeOperation } from './execute-operation';
import { listAvailableOperations } from './list-available-operations';
import { defineIntegration } from '../domain/integration-manifest';
import { defineOperation } from '../domain/integration-operation';
import type { IntegrationDependencies } from './dependencies';
import type { ConnectionRepository, IntegrationConnection } from '../ports/connection-repository';
import type { CredentialVault } from '../ports/credential-vault';
import type { ExecutionRecord, ExecutionRecorder } from '../ports/execution-recorder';
import type {
	IntegrationOperationHandler,
	IntegrationProvider
} from '../ports/integration-provider';

// Fake ports, not the in-memory adapters: application-layer tests depend on ports only, exactly as
// the executor does.
function fakeConnections(rows: readonly IntegrationConnection[]): ConnectionRepository {
	const store = [...rows];
	return {
		async findById(organizationId, connectionId) {
			const row = store.find((entry) => entry.id === connectionId);
			return row && row.organizationId === organizationId ? row : null;
		},
		async listByOrganisation(organizationId) {
			return store.filter((entry) => entry.organizationId === organizationId);
		},
		async save(connection) {
			store.push(connection);
		},
		async updateStatus(organizationId, connectionId, patch) {
			const index = store.findIndex(
				(entry) => entry.id === connectionId && entry.organizationId === organizationId
			);
			if (index === -1) return null;
			const updated = {
				...store[index],
				status: patch.status,
				credentialRef: patch.credentialRef ?? store[index].credentialRef
			};
			store[index] = updated;
			return updated;
		}
	};
}

function fakeRecorder(): ExecutionRecorder & { entries: ExecutionRecord[] } {
	const entries: ExecutionRecord[] = [];
	return {
		entries,
		async record(entry) {
			entries.push(entry);
		}
	};
}

function fakeVault(store: Record<string, Record<string, string>>): CredentialVault {
	return {
		async store(credentialRef, credentials) {
			store[credentialRef] = { ...credentials };
		},
		async resolve(credentialRef) {
			const credentials = store[credentialRef];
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
			delete store[credentialRef];
		}
	};
}

// A fake provider with one echo operation. Because the executor depends on ports, the whole path is
// testable in-memory with no HTTP and no real vendor.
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
		required: ['message', 'seenKey'],
		additionalProperties: false,
		properties: { message: { type: 'string' }, seenKey: { type: 'string' } }
	}
});

const fakeManifest = defineIntegration({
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

function createFakeProvider(handler?: IntegrationOperationHandler): IntegrationProvider {
	return {
		manifest: fakeManifest,
		async testConnection() {
			return { ok: true, value: undefined };
		},
		operations: {
			'echo.say':
				handler ??
				(async (context, input) => ({
					ok: true,
					value: {
						message: (input as { message: string }).message,
						seenKey: context.credentials.key
					}
				}))
		}
	};
}

const activeConnection: IntegrationConnection = {
	id: 'conn-1',
	organizationId: 'tenant-1',
	providerId: 'faker',
	externalAccountId: 'acct-1',
	displayName: 'Faker account',
	authMode: 'api-key',
	credentialRef: 'cred-1',
	grantedScopes: [],
	status: 'active',
	expiresAt: null,
	refreshAfter: null,
	createdBy: 'user-1',
	createdAt: '2026-08-03T00:00:00Z',
	updatedAt: '2026-08-03T00:00:00Z'
};

function createDeps(
	connections: IntegrationConnection[],
	provider: IntegrationProvider = createFakeProvider()
): IntegrationDependencies & { loadProvider: ReturnType<typeof vi.fn> } {
	return {
		connections: fakeConnections(connections),
		credentials: fakeVault({ 'cred-1': { key: 'secret-key' } }),
		loadProvider: vi.fn(async () => provider)
	};
}

const validRequest = {
	organizationId: 'tenant-1',
	connectionId: 'conn-1',
	operationId: 'echo.say',
	input: { message: 'hi' }
} as const;

describe('executeOperation', () => {
	it('runs the operation and validates input and output', async () => {
		const deps = createDeps([activeConnection]);

		const result = await executeOperation(deps, {
			organizationId: 'tenant-1',
			connectionId: 'conn-1',
			operationId: 'echo.say',
			input: { message: 'hi' }
		});

		expect(result).toEqual({ ok: true, value: { message: 'hi', seenKey: 'secret-key' } });
	});

	it('resolves credentials by the connection ref and never asks the caller for them', async () => {
		const deps = createDeps([activeConnection]);
		const resolve = vi.spyOn(deps.credentials, 'resolve');

		await executeOperation(deps, {
			organizationId: 'tenant-1',
			connectionId: 'conn-1',
			operationId: 'echo.say',
			input: { message: 'hi' }
		});

		expect(resolve).toHaveBeenCalledWith('cred-1');
	});

	it('rejects an unknown connection', async () => {
		const deps = createDeps([activeConnection]);

		const result = await executeOperation(deps, {
			organizationId: 'tenant-1',
			connectionId: 'missing',
			operationId: 'echo.say',
			input: { message: 'hi' }
		});

		expect(result).toEqual({
			ok: false,
			error: {
				code: 'invalid-request',
				message: 'Unknown connection for this tenant.',
				retryable: false
			}
		});
	});

	it('does not resolve a connection owned by another tenant', async () => {
		const deps = createDeps([activeConnection]);

		const result = await executeOperation(deps, {
			organizationId: 'tenant-2',
			connectionId: 'conn-1',
			operationId: 'echo.say',
			input: { message: 'hi' }
		});

		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error.code).toBe('invalid-request');
	});

	it('rejects a revoked connection as an auth failure', async () => {
		const deps = createDeps([{ ...activeConnection, status: 'revoked' }]);

		const result = await executeOperation(deps, {
			organizationId: 'tenant-1',
			connectionId: 'conn-1',
			operationId: 'echo.say',
			input: { message: 'hi' }
		});

		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error.code).toBe('authentication');
	});

	it('rejects an unknown operation', async () => {
		const deps = createDeps([activeConnection]);

		const result = await executeOperation(deps, {
			organizationId: 'tenant-1',
			connectionId: 'conn-1',
			operationId: 'echo.shout',
			input: { message: 'hi' }
		});

		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error.code).toBe('invalid-request');
	});

	it('rejects input that fails the operation schema before calling the provider', async () => {
		const handler = vi.fn<IntegrationOperationHandler>(async () => ({
			ok: true,
			value: { message: 'x', seenKey: 'y' }
		}));
		const deps = createDeps([activeConnection], createFakeProvider(handler));

		const result = await executeOperation(deps, {
			organizationId: 'tenant-1',
			connectionId: 'conn-1',
			operationId: 'echo.say',
			input: { message: 42 }
		});

		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error.code).toBe('invalid-request');
		expect(handler).not.toHaveBeenCalled();
	});

	it('flags provider output that fails its schema as a provider error', async () => {
		const badHandler: IntegrationOperationHandler = async () => ({
			ok: true,
			value: { message: 'only-message' }
		});
		const deps = createDeps([activeConnection], createFakeProvider(badHandler));

		const result = await executeOperation(deps, {
			organizationId: 'tenant-1',
			connectionId: 'conn-1',
			operationId: 'echo.say',
			input: { message: 'hi' }
		});

		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error.code).toBe('provider-error');
	});

	// Nothing escapes as an exception: every dependency the executor calls can throw, and each one has
	// to arrive at the caller as a normalized failure instead.
	describe('normalizes thrown failures', () => {
		it('maps a credential ref the vault cannot resolve to an auth failure', async () => {
			const deps = createDeps([{ ...activeConnection, credentialRef: 'rotated-away' }]);

			const result = await executeOperation(deps, validRequest);

			expect(result).toEqual({
				ok: false,
				error: {
					code: 'authentication',
					message: 'Could not resolve credentials for this connection.',
					retryable: false
				}
			});
		});

		it('does not leak the vault error text to the caller', async () => {
			const deps = createDeps([{ ...activeConnection, credentialRef: 'rotated-away' }]);

			const result = await executeOperation(deps, validRequest);

			expect(result.ok).toBe(false);
			if (!result.ok) expect(result.error.message).not.toContain('rotated-away');
		});

		it('maps an unloadable provider to a provider error', async () => {
			const deps = createDeps([activeConnection]);
			deps.loadProvider.mockRejectedValue(new Error('Unknown integration provider: faker'));

			const result = await executeOperation(deps, validRequest);

			expect(result.ok).toBe(false);
			if (!result.ok) expect(result.error.code).toBe('provider-error');
		});

		it('maps a handler that throws instead of returning a failure', async () => {
			const throwing: IntegrationOperationHandler = async () => {
				throw new Error('vendor client exploded');
			};
			const deps = createDeps([activeConnection], createFakeProvider(throwing));

			const result = await executeOperation(deps, validRequest);

			expect(result.ok).toBe(false);
			if (!result.ok) {
				expect(result.error.code).toBe('provider-error');
				expect(result.error.message).toBe('vendor client exploded');
			}
		});

		it('maps a connection repository outage to a retryable failure', async () => {
			const deps = createDeps([activeConnection]);
			vi.spyOn(deps.connections, 'findById').mockRejectedValue(new Error('D1 unavailable'));

			const result = await executeOperation(deps, validRequest);

			expect(result).toEqual({
				ok: false,
				error: {
					code: 'unavailable',
					message: 'Could not load the connection.',
					retryable: true
				}
			});
		});
	});

	describe('execution records', () => {
		it('records metadata for a successful execution and no payloads', async () => {
			const executions = fakeRecorder();
			const deps = { ...createDeps([activeConnection]), executions };

			await executeOperation(deps, {
				...validRequest,
				idempotencyKey: 'key-1',
				traceId: 'trace-1'
			});

			expect(executions.entries).toHaveLength(1);
			expect(executions.entries[0]).toMatchObject({
				organizationId: 'tenant-1',
				connectionId: 'conn-1',
				providerId: 'faker',
				operationId: 'echo.say',
				idempotencyKey: 'key-1',
				traceId: 'trace-1',
				outcome: 'success',
				failureCode: null
			});
			expect(JSON.stringify(executions.entries[0])).not.toContain('secret-key');
			expect(JSON.stringify(executions.entries[0])).not.toContain('hi');
		});

		it('records the failure code when an execution fails', async () => {
			const executions = fakeRecorder();
			const deps = { ...createDeps([{ ...activeConnection, status: 'revoked' }]), executions };

			await executeOperation(deps, validRequest);

			expect(executions.entries[0]).toMatchObject({
				outcome: 'failure',
				failureCode: 'authentication'
			});
		});

		it('does not record an execution for a connection the tenant does not own', async () => {
			const executions = fakeRecorder();
			const deps = { ...createDeps([activeConnection]), executions };

			await executeOperation(deps, { ...validRequest, organizationId: 'tenant-2' });

			expect(executions.entries).toEqual([]);
		});

		it('returns the execution result even when the recorder fails', async () => {
			const deps = {
				...createDeps([activeConnection]),
				executions: {
					async record() {
						throw new Error('recorder outage');
					}
				}
			};

			const result = await executeOperation(deps, validRequest);

			expect(result).toEqual({ ok: true, value: { message: 'hi', seenKey: 'secret-key' } });
		});
	});
});

describe('listAvailableOperations', () => {
	it('enumerates a tenant operations with their schemas', async () => {
		const deps = createDeps([activeConnection]);

		const operations = await listAvailableOperations(deps, { organizationId: 'tenant-1' });

		expect(operations).toEqual([
			{
				connectionId: 'conn-1',
				providerId: 'faker',
				operationId: 'echo.say',
				capability: 'data.read',
				summary: 'Echoes the message back.',
				input: echo.input,
				output: echo.output
			}
		]);
	});

	it('excludes connections owned by another tenant', async () => {
		const deps = createDeps([activeConnection]);

		const operations = await listAvailableOperations(deps, { organizationId: 'tenant-2' });

		expect(operations).toEqual([]);
	});

	it.each(['revoked', 'expired', 'error'] as const)(
		'does not advertise operations for a %s connection',
		async (status) => {
			const deps = createDeps([{ ...activeConnection, status }]);

			const operations = await listAvailableOperations(deps, { organizationId: 'tenant-1' });

			expect(operations).toEqual([]);
		}
	);

	it('does not advertise a requested connection that is no longer active', async () => {
		const deps = createDeps([{ ...activeConnection, status: 'revoked' }]);

		const operations = await listAvailableOperations(deps, {
			organizationId: 'tenant-1',
			connectionIds: ['conn-1']
		});

		expect(operations).toEqual([]);
	});
});
