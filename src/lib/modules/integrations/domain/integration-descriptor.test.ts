import { describe, expect, it } from 'vitest';

import { toManifest, type IntegrationDescriptor } from './integration-descriptor';

const base: IntegrationDescriptor = {
	id: 'mock-saas',
	displayName: 'Mock SaaS',
	version: '1.0.0',
	baseUrl: 'https://api.example.test',
	auth: {
		type: 'oauth2-client-credentials',
		tokenUrl: 'https://api.example.test/token',
		scope: 'read write'
	},
	operations: [
		{
			id: 'products.list',
			capability: 'data.read',
			summary: 'List products.',
			request: { method: 'GET', path: '/api/products' },
			output: { type: 'object', properties: { total: { type: 'number' } } }
		}
	]
};

describe('toManifest', () => {
	it('turns a client-credentials descriptor into a connectable manifest', () => {
		const manifest = toManifest(base);

		expect(manifest.id).toBe('mock-saas');
		expect(manifest.contractVersion).toBe(1);
		expect(manifest.auth).toEqual({
			type: 'oauth2',
			flow: 'client-credentials',
			scopes: ['read', 'write'],
			fields: ['clientId', 'clientSecret']
		});
		expect(manifest.operations).toHaveLength(1);
	});

	it('derives capabilities from the operations when none are declared', () => {
		expect(toManifest(base).capabilities).toEqual(['data.read']);
	});

	it('synthesizes an input schema requiring every path placeholder', () => {
		const manifest = toManifest({
			...base,
			operations: [
				{
					id: 'orders.get',
					capability: 'data.read',
					summary: 'Get one order.',
					request: { method: 'GET', path: '/api/orders/{orderId}' },
					output: { type: 'object', properties: {} }
				}
			]
		});

		expect(manifest.operations[0].input).toEqual({
			type: 'object',
			additionalProperties: false,
			required: ['orderId'],
			properties: { orderId: { type: 'string' } }
		});
	});

	it('rejects a path placeholder the input schema does not require', () => {
		expect(() =>
			toManifest({
				...base,
				operations: [
					{
						id: 'orders.get',
						capability: 'data.read',
						summary: 'Get one order.',
						request: { method: 'GET', path: '/api/orders/{orderId}' },
						input: { type: 'object', properties: { orderId: { type: 'string' } } },
						output: { type: 'object', properties: {} }
					}
				]
			})
		).toThrow(/orderId/);
	});

	it('rejects an operation naming a capability the platform does not define', () => {
		expect(() =>
			toManifest({
				...base,
				operations: [{ ...base.operations[0], capability: 'crm.read' }]
			})
		).toThrow(/crm.read/);
	});

	it('rejects an id that is not a kebab-case slug', () => {
		expect(() => toManifest({ ...base, id: 'Mock SaaS' })).toThrow(/kebab-case/);
	});
});
