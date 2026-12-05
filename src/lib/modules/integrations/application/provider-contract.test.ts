import { describe, expect, it } from 'vitest';
import { INTEGRATION_CONTRACT_VERSION, defineIntegration } from '../domain/integration-manifest';
import { defineOperation } from '../domain/integration-operation';
import { validateProviderContract } from './provider-contract';

const createItem = defineOperation({
	id: 'items.create',
	capability: 'data.write',
	summary: 'Create an item.',
	input: { type: 'object', required: ['name'], properties: { name: { type: 'string' } } },
	output: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } }
});

const manifest = defineIntegration({
	id: 'contract-fixture',
	displayName: 'Contract fixture',
	version: '1.0.0',
	contractVersion: INTEGRATION_CONTRACT_VERSION,
	auth: { type: 'api-key', fields: ['token'] },
	capabilities: ['data.write'],
	operations: [createItem],
	webhooks: false,
	polling: false
});

describe('integration provider contract', () => {
	it('accepts a provider whose implementation matches its manifest', () => {
		expect(
			validateProviderContract({
				manifest,
				testConnection: async () => ({ ok: true, value: undefined }),
				operations: { 'items.create': async () => ({ ok: true, value: { id: 'x' } }) }
			})
		).toEqual([]);
	});

	it('reports a missing operation handler', () => {
		expect(
			validateProviderContract({
				manifest,
				testConnection: async () => ({ ok: true, value: undefined }),
				operations: {}
			})
		).toContain('Missing operation handler: items.create');
	});
});
