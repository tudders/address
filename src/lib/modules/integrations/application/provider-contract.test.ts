import { describe, expect, it } from 'vitest';
import { INTEGRATION_CONTRACT_VERSION, defineIntegration } from '../domain/integration-manifest';
import { chatConverse, modelsList } from '../domain/ai-generate';
import { defineOperation, type IntegrationOperation } from '../domain/integration-operation';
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

describe('the ai.generate contract', () => {
	const handler = async () => ({ ok: true as const, value: {} });
	const generating = (operations: readonly IntegrationOperation[]) =>
		defineIntegration({
			id: 'generate-fixture',
			displayName: 'Generate fixture',
			version: '1.0.0',
			contractVersion: INTEGRATION_CONTRACT_VERSION,
			auth: { type: 'api-key', fields: ['apiKey'] },
			capabilities: ['ai.generate'],
			operations,
			webhooks: false,
			polling: false
		});
	const providerOf = (operations: readonly IntegrationOperation[]) => ({
		manifest: generating(operations),
		testConnection: async () => ({ ok: true as const, value: undefined }),
		operations: Object.fromEntries(operations.map((operation) => [operation.id, handler]))
	});

	it('accepts a provider that declares both operations exactly as the capability defines them', () => {
		expect(validateProviderContract(providerOf([chatConverse, modelsList]))).toEqual([]);
	});

	it('accepts operations of its own beside them', () => {
		const extra = defineOperation({
			id: 'chat.complete',
			capability: 'ai.generate',
			summary: 'One prompt.',
			input: { type: 'object', properties: {} },
			output: { type: 'object', properties: {} }
		});
		expect(validateProviderContract(providerOf([extra, chatConverse, modelsList]))).toEqual([]);
	});

	it('rejects a provider declaring ai.generate without models.list', () => {
		expect(validateProviderContract(providerOf([chatConverse]))).toContain(
			'Capability ai.generate requires operation models.list.'
		);
	});

	it('rejects a provider declaring ai.generate without chat.converse', () => {
		expect(validateProviderContract(providerOf([modelsList]))).toContain(
			'Capability ai.generate requires operation chat.converse.'
		);
	});

	it('rejects an operation of the contract whose schema differs from the shared one', () => {
		const looser = defineOperation({
			...modelsList,
			output: { type: 'object', properties: { models: { type: 'array' } } }
		});
		expect(validateProviderContract(providerOf([chatConverse, looser]))).toContain(
			'Operation models.list must use the shared ai.generate definition.'
		);
	});

	it('takes an equal copy of the shared definition, not only the same object', () => {
		const copy = defineOperation(structuredClone({ ...chatConverse }));
		expect(validateProviderContract(providerOf([copy, modelsList]))).toEqual([]);
	});
});
