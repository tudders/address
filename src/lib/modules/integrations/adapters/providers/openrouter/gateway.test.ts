import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { gatewayRoute } from './client';
import { createProvider } from './provider';

// `chat.converse` through Cloudflare AI Gateway, against a local HTTP server standing in for the
// gateway: what the provider sends (the URL and every `cf-aig-*` header) and how it reads the
// gateway's guardrail refusals. No request leaves the machine.

interface Seen {
	method: string;
	url: string;
	headers: IncomingHttpHeaders;
	body: Record<string, unknown>;
}

let server: Server;
let base: string;
let seen: Seen[];
let reply: { status: number; body: unknown };

beforeAll(async () => {
	server = createServer((request, response) => {
		let raw = '';
		request.on('data', (chunk) => (raw += chunk));
		request.on('end', () => {
			seen.push({
				method: request.method ?? '',
				url: request.url ?? '',
				headers: request.headers,
				body: raw ? JSON.parse(raw) : {}
			});
			response.writeHead(reply.status, { 'content-type': 'application/json' });
			response.end(JSON.stringify(reply.body));
		});
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/acct/address/openrouter`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

beforeEach(() => {
	seen = [];
	reply = {
		status: 200,
		body: {
			model: 'anthropic/claude-haiku-5.5',
			choices: [{ message: { content: 'Hi.' } }],
			usage: { prompt_tokens: 12, completion_tokens: 3, cost: 0.000_002_7 }
		}
	};
});

const settings =
	(values: Record<string, string>) =>
	(key: string): string | undefined =>
		values[key];

const gatewaySettings = () =>
	settings({
		CF_ACCOUNT_ID: 'acct',
		AI_GATEWAY_ID: 'address',
		AI_GATEWAY_TOKEN: 'gateway-token',
		AI_GATEWAY_BASE_URL: base
	});

const context = {
	organizationId: 'org-1',
	connectionId: 'conn-1',
	credentials: { apiKey: 'sk-or-tenant' }
};

const input = {
	model: 'anthropic/claude-haiku-5.5',
	messages: [{ role: 'user', content: 'hello' }],
	maxTokens: 64,
	trace: { agent: 'scout', task: 'reply', cause: 'message-1' },
	price: { inputUsdPerToken: 0.000_000_1, outputUsdPerToken: 0.000_000_5 }
};

describe('the route', () => {
	it('goes through the gateway only when the account, gateway, and token are all set', () => {
		expect(gatewayRoute(settings({}))).toEqual({
			via: 'direct',
			base: 'https://openrouter.ai/api/v1'
		});
		expect(
			gatewayRoute(settings({ CF_ACCOUNT_ID: 'acct', AI_GATEWAY_ID: 'address' }))
		).toMatchObject({ via: 'direct' });
		expect(
			gatewayRoute(
				settings({ CF_ACCOUNT_ID: 'acct', AI_GATEWAY_ID: 'address', AI_GATEWAY_TOKEN: 't' })
			)
		).toEqual({
			via: 'gateway',
			base: 'https://gateway.ai.cloudflare.com/v1/acct/address/openrouter',
			token: 't'
		});
	});

	it('takes another base URL, e.g. the `/openrouter/v1` form', () => {
		expect(
			gatewayRoute(
				settings({
					CF_ACCOUNT_ID: 'a',
					AI_GATEWAY_ID: 'g',
					AI_GATEWAY_TOKEN: 't',
					AI_GATEWAY_BASE_URL: 'https://gateway.ai.cloudflare.com/v1/a/g/openrouter/v1/'
				})
			)
		).toMatchObject({ base: 'https://gateway.ai.cloudflare.com/v1/a/g/openrouter/v1' });
	});
});

describe('chat.converse through AI Gateway', () => {
	it("sends the tenant's key, the app's gateway token, the labels, the price, and no-wholesale", async () => {
		const provider = createProvider(gatewaySettings());
		const result = await provider.operations['chat.converse'](context, input);

		expect(result).toMatchObject({
			ok: true,
			value: { text: 'Hi.', usage: { inputTokens: 12, outputTokens: 3, costUsd: 0.000_002_7 } }
		});
		expect(seen).toHaveLength(1);
		const [call] = seen;
		expect(call.method).toBe('POST');
		expect(call.url).toBe('/v1/acct/address/openrouter/chat/completions');
		expect(call.headers.authorization).toBe('Bearer sk-or-tenant');
		expect(call.headers['cf-aig-authorization']).toBe('Bearer gateway-token');
		expect(call.headers['cf-aig-no-wholesale']).toBe('true');
		expect(JSON.parse(String(call.headers['cf-aig-metadata']))).toEqual({
			org: 'org-1',
			agent: 'scout',
			task: 'reply',
			cause: 'message-1'
		});
		expect(JSON.parse(String(call.headers['cf-aig-custom-cost']))).toEqual({
			per_token_in: 0.000_000_1,
			per_token_out: 0.000_000_5
		});
		expect(call.body).toEqual({
			model: 'anthropic/claude-haiku-5.5',
			messages: [{ role: 'user', content: 'hello' }],
			max_tokens: 64,
			usage: { include: true }
		});
	});

	it.each([
		[2016, 'blocked the prompt'],
		[2017, "blocked the model's answer"]
	])('reads guardrail code %i as blocked', async (code, message) => {
		reply = {
			status: 400,
			body: { success: false, result: [], messages: [], error: [{ code, message: 'Blocked' }] }
		};
		const result = await createProvider(gatewaySettings()).operations['chat.converse'](
			context,
			input
		);
		expect(result).toEqual({
			ok: false,
			error: { code: 'blocked', message: expect.stringContaining(message), retryable: false }
		});
	});

	it("does not blame the tenant's key when the gateway rejects the app's token", async () => {
		reply = {
			status: 401,
			body: { success: false, error: [{ code: 2009, message: 'Unauthorized' }] }
		};
		const result = await createProvider(gatewaySettings()).operations['chat.converse'](
			context,
			input
		);
		expect(result).toMatchObject({ ok: false, error: { code: 'provider-error' } });
	});

	it("still reads OpenRouter's own refusal of the tenant's key as an authentication failure", async () => {
		reply = { status: 401, body: { error: { message: 'No auth credentials found', code: 401 } } };
		const result = await createProvider(gatewaySettings()).operations['chat.converse'](
			context,
			input
		);
		expect(result).toMatchObject({ ok: false, error: { code: 'authentication' } });
	});
});
