import { afterEach, describe, expect, it, vi } from 'vitest';

import { createDeclarativeProvider } from './http-provider';
import type { IntegrationDescriptor } from '../../domain/integration-descriptor';

const oauthDescriptor: IntegrationDescriptor = {
	id: 'mock-saas',
	displayName: 'Mock SaaS',
	version: '1.0.0',
	baseUrl: 'https://api.example.test',
	auth: {
		type: 'oauth2-client-credentials',
		tokenUrl: 'https://auth.example.test/token',
		scope: 'read'
	},
	operations: [
		{
			id: 'products.list',
			capability: 'data.read',
			summary: 'List products.',
			request: { method: 'GET', path: '/api/products', query: ['limit'] },
			input: { type: 'object', properties: { limit: { type: 'number' } } },
			output: { type: 'object', properties: { total: { type: 'number' } } }
		},
		{
			id: 'orders.get',
			capability: 'data.read',
			summary: 'Get one order.',
			request: { method: 'GET', path: '/api/orders/{orderId}' },
			input: { type: 'object', required: ['orderId'], properties: { orderId: { type: 'string' } } },
			output: { type: 'object', properties: {} }
		}
	]
};

const credentials = { clientId: 'client-1', clientSecret: 'secret-1' };
const context = { organizationId: 'tenant-1', connectionId: 'conn-1', credentials };

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' }
	});
}

/** Answers the token endpoint, then hands every other request to `onApiCall`. */
function stubFetch(onApiCall: (request: Request) => Response) {
	const calls: Request[] = [];
	const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input instanceof URL ? input.toString() : input, init);
		calls.push(request);
		if (request.url.startsWith('https://auth.example.test/token')) {
			return jsonResponse({ access_token: 'token-abc', token_type: 'Bearer', expires_in: 3600 });
		}
		return onApiCall(request);
	});
	vi.stubGlobal('fetch', fetchMock);
	return calls;
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('declarative provider', () => {
	it('exchanges client credentials and sends the token as a bearer header', async () => {
		const calls = stubFetch(() => jsonResponse({ total: 0 }));
		const provider = createDeclarativeProvider(oauthDescriptor);

		const result = await provider.operations['products.list'](context, { limit: 5 });

		expect(result).toEqual({ ok: true, value: { total: 0 } });
		const [tokenCall, apiCall] = calls;
		expect(tokenCall.method).toBe('POST');
		await expect(tokenCall.text()).resolves.toContain('grant_type=client_credentials');
		expect(apiCall.url).toBe('https://api.example.test/api/products?limit=5');
		expect(apiCall.headers.get('authorization')).toBe('Bearer token-abc');
	});

	it('fills path placeholders from the operation input', async () => {
		const calls = stubFetch(() => jsonResponse({}));
		const provider = createDeclarativeProvider(oauthDescriptor);

		await provider.operations['orders.get'](context, { orderId: 'ord 7/9' });

		expect(calls[1].url).toBe('https://api.example.test/api/orders/ord%207%2F9');
	});

	it('reports rejected client credentials as an authentication failure', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => jsonResponse({ error: 'invalid_client' }, 401))
		);
		const provider = createDeclarativeProvider(oauthDescriptor);

		const result = await provider.testConnection(context);

		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.error.code).toBe('authentication');
		// The token endpoint's body is not echoed: it routinely contains the client id.
		expect(result.error.message).not.toContain('invalid_client');
	});

	it('maps API status codes onto the shared failure codes', async () => {
		const provider = createDeclarativeProvider(oauthDescriptor);

		stubFetch(() => jsonResponse({ message: 'nope' }, 403));
		await expect(provider.operations['products.list'](context, {})).resolves.toMatchObject({
			ok: false,
			error: { code: 'authentication', retryable: false }
		});

		stubFetch(
			() =>
				new Response('slow down', {
					status: 429,
					headers: { 'retry-after': '30' }
				})
		);
		await expect(provider.operations['products.list'](context, {})).resolves.toMatchObject({
			ok: false,
			error: { code: 'rate-limited', retryable: true, retryAfterSeconds: 30 }
		});

		stubFetch(() => new Response('boom', { status: 503 }));
		await expect(provider.operations['products.list'](context, {})).resolves.toMatchObject({
			ok: false,
			error: { code: 'unavailable', retryable: true }
		});
	});

	it('returns a retryable failure when the transport fails', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				throw new Error('network down');
			})
		);
		const provider = createDeclarativeProvider(oauthDescriptor);

		await expect(provider.operations['products.list'](context, {})).resolves.toMatchObject({
			ok: false,
			error: { code: 'unavailable', retryable: true }
		});
	});

	it('sends an API key straight through without a token exchange', async () => {
		const calls = stubFetch(() => jsonResponse({ total: 1 }));
		const provider = createDeclarativeProvider({
			...oauthDescriptor,
			auth: {
				type: 'api-key',
				fields: ['apiKey'],
				placement: { in: 'header', name: 'x-api-key' }
			}
		});

		const result = await provider.operations['products.list'](
			{ ...context, credentials: { apiKey: 'key-123' } },
			{}
		);

		expect(result).toEqual({ ok: true, value: { total: 1 } });
		expect(calls).toHaveLength(1);
		expect(calls[0].headers.get('x-api-key')).toBe('key-123');
	});
});
