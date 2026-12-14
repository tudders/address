import { describe, expect, it, vi } from 'vitest';

import { executeSealed, providerOfSealed, sealConnection } from './sealed-connection';
import { defineIntegration } from '../domain/integration-manifest';
import { defineOperation } from '../domain/integration-operation';
import type { ConnectionRepository, IntegrationConnection } from '../ports/connection-repository';
import type { CredentialVault, SealedCredential } from '../ports/credential-vault';
import type { IntegrationProvider } from '../ports/integration-provider';

// A sealed connection runs through the same executor as any other, reading nothing: the connection
// is the snapshot in the seal, and the credential is opened from it (agents stage 5).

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

const provider: IntegrationProvider = {
	manifest: defineIntegration({
		id: 'faker',
		displayName: 'Faker',
		version: '1.0.0',
		contractVersion: 1,
		auth: { type: 'api-key', fields: ['key'] },
		capabilities: ['data.read'],
		operations: [echo],
		webhooks: false,
		polling: false
	}),
	async testConnection() {
		return { ok: true, value: undefined };
	},
	operations: {
		'echo.say': async (context, input) => ({
			ok: true,
			value: { message: (input as { message: string }).message, seenKey: context.credentials.key }
		})
	}
};

const connection: IntegrationConnection = {
	id: 'conn-1',
	organizationId: 'tenant-1',
	providerId: 'faker',
	externalAccountId: null,
	displayName: 'Personal',
	authMode: 'api-key',
	credentialRef: 'cred-1',
	grantedScopes: [],
	status: 'active',
	expiresAt: null,
	refreshAfter: null,
	createdBy: 'user-1',
	createdAt: '2026-12-12T00:00:00Z',
	updatedAt: '2026-12-12T00:00:00Z'
};

function repository(rows: readonly IntegrationConnection[]): ConnectionRepository {
	return {
		findById: vi.fn(async (organizationId: string, connectionId: string) => {
			const row = rows.find((entry) => entry.id === connectionId);
			return row && row.organizationId === organizationId ? row : null;
		}),
		listByOrganisation: vi.fn(async () => rows),
		save: vi.fn(),
		updateStatus: vi.fn()
	};
}

// "Sealed" by reversing the JSON: enough to prove the seal travels encrypted and is opened by the
// vault, never read as plaintext along the way.
const vault: Pick<CredentialVault, 'seal' | 'open'> = {
	async seal(ref) {
		if (ref !== 'cred-1') throw new Error('No credentials stored for that ref.');
		const json = JSON.stringify({ key: 'secret-key' });
		return {
			ciphertext: [...json].reverse().join(''),
			nonce: 'n',
			algorithm: 'test',
			keyVersion: 1
		};
	},
	async open(sealed: SealedCredential) {
		if (sealed.keyVersion !== 1)
			throw new Error('Credential was written with a different key version.');
		return JSON.parse([...sealed.ciphertext].reverse().join('')) as Record<string, string>;
	}
};

const deps = (rows = [connection]) => ({
	connections: repository(rows),
	credentials: { ...vault, store: vi.fn(), resolve: vi.fn(), delete: vi.fn() }
});

describe('sealing a connection', () => {
	it('keeps the connection and its credential still encrypted', async () => {
		const sealed = await sealConnection(deps(), {
			organizationId: 'tenant-1',
			connectionId: 'conn-1'
		});
		expect(sealed?.connection.displayName).toBe('Personal');
		expect(sealed?.sealed).not.toContain('secret-key');
	});

	it.each([
		['another tenant', [connection], 'tenant-2'],
		['a revoked connection', [{ ...connection, status: 'revoked' as const }], 'tenant-1'],
		['one that refreshes', [{ ...connection, refreshAfter: '2026-12-13T00:00:00Z' }], 'tenant-1']
	])('refuses %s', async (_name, rows, organizationId) => {
		expect(await sealConnection(deps(rows), { organizationId, connectionId: 'conn-1' })).toBeNull();
	});
});

describe('running a sealed connection', () => {
	const sealedFor = async () =>
		(await sealConnection(deps(), { organizationId: 'tenant-1', connectionId: 'conn-1' }))!.sealed;
	const request = {
		organizationId: 'tenant-1',
		operationId: 'echo.say',
		input: { message: 'hello' }
	};

	it('runs the operation on the opened credential, reading no connection or vault row', async () => {
		const sealed = await sealedFor();
		const loadProvider = vi.fn(async () => provider);
		const result = await executeSealed({ open: vault.open, loadProvider }, sealed, request);
		expect(result).toEqual({ ok: true, value: { message: 'hello', seenKey: 'secret-key' } });
	});

	it("is an unknown connection for another tenant's request", async () => {
		const sealed = await sealedFor();
		const result = await executeSealed(
			{ open: vault.open, loadProvider: async () => provider },
			sealed,
			{ ...request, organizationId: 'tenant-2' }
		);
		expect(result).toMatchObject({ ok: false, error: { code: 'invalid-request' } });
	});

	it('is an authentication failure when the seal cannot be opened', async () => {
		const sealed = await sealedFor();
		const tampered = sealed.replace('"keyVersion":1', '"keyVersion":2');
		const result = await executeSealed(
			{ open: vault.open, loadProvider: async () => provider },
			tampered,
			request
		);
		expect(result).toMatchObject({ ok: false, error: { code: 'authentication' } });
	});

	it("passes a streaming operation's partials through, as the executor gives them", async () => {
		const tell = defineOperation({
			id: 'story.tell',
			capability: 'data.read',
			summary: 'Tells a story, a piece at a time.',
			streams: 'text',
			input: { type: 'object', additionalProperties: false, properties: {} },
			output: {
				type: 'object',
				required: ['text'],
				additionalProperties: false,
				properties: { text: { type: 'string' } }
			}
		});
		const streaming: IntegrationProvider = {
			...provider,
			manifest: { ...provider.manifest, operations: [echo, tell] },
			operations: {
				...provider.operations,
				'story.tell': async (context) => {
					context.onPartial?.('Once ');
					context.onPartial?.('more.');
					return { ok: true, value: { text: 'Once more.' } };
				}
			}
		};
		const deltas: string[] = [];
		const result = await executeSealed(
			{ open: vault.open, loadProvider: async () => streaming },
			await sealedFor(),
			{
				organizationId: 'tenant-1',
				operationId: 'story.tell',
				input: {},
				onPartial: (delta) => deltas.push(delta)
			}
		);
		expect(deltas).toEqual(['Once ', 'more.']);
		expect(result).toEqual({ ok: true, value: { text: 'Once more.' } });
	});

	it('is an unknown connection when the seal is not one', async () => {
		const result = await executeSealed(
			{ open: vault.open, loadProvider: async () => provider },
			'not a seal',
			request
		);
		expect(result).toMatchObject({ ok: false, error: { code: 'invalid-request' } });
	});
});

describe('the provider inside a sealed connection', () => {
	it('is read without opening the credential', async () => {
		const open = vi.fn(vault.open);
		const sealed = (await sealConnection(
			{ ...deps(), credentials: { ...deps().credentials, open } },
			{ organizationId: 'tenant-1', connectionId: 'conn-1' }
		))!.sealed;

		expect(providerOfSealed(sealed)).toBe(connection.providerId);
		expect(open).not.toHaveBeenCalled();
	});

	it.each([
		['not a seal', 'not a seal'],
		['JSON that is not a seal', '{"v":1}'],
		['a seal of another version', JSON.stringify({ v: 2, connection: { providerId: 'x' } })],
		['null', 'null']
	])('is null for %s', (_name, sealed) => {
		expect(providerOfSealed(sealed)).toBeNull();
	});
});
