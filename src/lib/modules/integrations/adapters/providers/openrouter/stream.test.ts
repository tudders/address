import { afterEach, describe, expect, it, vi } from 'vitest';

import { executeOperation } from '../../../application/execute-operation';
import type { IntegrationDependencies } from '../../../application/dependencies';
import type { IntegrationConnection } from '../../../ports/connection-repository';
import { createProvider } from './provider';

// `chat.converse` streamed over OpenRouter's server-sent events (agents stage 8), replayed from a
// recorded response: keep-alive comments, content deltas, the final usage chunk, and `[DONE]`. The
// transport is a stubbed `fetch`, so the bytes arrive split wherever the test cuts them and nothing
// leaves the machine.

const model = 'anthropic/claude-haiku-5.5';

const chunk = (delta: Record<string, unknown>, finish: string | null = null) =>
	`data: ${JSON.stringify({
		id: 'gen-1765540000-a1B2c3',
		provider: 'Anthropic',
		model,
		object: 'chat.completion.chunk',
		created: 1765540000,
		choices: [
			{ index: 0, delta, finish_reason: finish, native_finish_reason: finish, logprobs: null }
		]
	})}\n\n`;

const usageChunk = `data: ${JSON.stringify({
	id: 'gen-1765540000-a1B2c3',
	provider: 'Anthropic',
	model,
	object: 'chat.completion.chunk',
	created: 1765540000,
	choices: [],
	usage: {
		prompt_tokens: 412,
		completion_tokens: 19,
		total_tokens: 431,
		cost: 0.000_050_7,
		prompt_tokens_details: { cached_tokens: 400, cache_write_tokens: 0 }
	}
})}\n\n`;

const pieces = ['{"say":"', 'Creating the forum ', 'Café ', 'Swap ☕.', '","actions":[]}'];
const whole = pieces.join('');

/** The response as OpenRouter sent it. */
const recorded = [
	': OPENROUTER PROCESSING\n\n',
	': OPENROUTER PROCESSING\n\n',
	chunk({ role: 'assistant', content: '' }),
	...pieces.map((content) => chunk({ role: 'assistant', content })),
	': OPENROUTER PROCESSING\n\n',
	chunk({ role: 'assistant', content: '' }, 'stop'),
	usageChunk,
	'data: [DONE]\n\n'
].join('');

const bytes = (text: string) => new TextEncoder().encode(text);

/** A body that arrives in slices of `size` bytes: lines and multi-byte characters are cut anywhere. */
function sliced(text: string, size: number, failAfter?: number): ReadableStream<Uint8Array> {
	const all = bytes(text);
	let at = 0;
	return new ReadableStream({
		pull(controller) {
			if (failAfter !== undefined && at >= failAfter) {
				controller.error(new Error('connection reset'));
				return;
			}
			if (at >= all.length) {
				controller.close();
				return;
			}
			controller.enqueue(all.slice(at, at + size));
			at += size;
		}
	});
}

const eventStream = (body: ReadableStream<Uint8Array>, status = 200) =>
	new Response(body, { status, headers: { 'content-type': 'text/event-stream' } });

function answerWith(response: () => Response) {
	const fetched = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () =>
		response()
	);
	vi.stubGlobal('fetch', fetched);
	return fetched;
}

const context = {
	organizationId: 'org-1',
	connectionId: 'conn-1',
	credentials: { apiKey: 'sk-or-tenant' }
};

const input = { model, messages: [{ role: 'user', content: 'Create a forum' }], maxTokens: 64 };

function converse(onPartial?: (delta: string) => void) {
	return createProvider().operations['chat.converse']({ ...context, onPartial }, input);
}

const expectedValue = {
	text: whole,
	model,
	usage: {
		inputTokens: 412,
		outputTokens: 19,
		cachedInputTokens: 400,
		cacheWriteTokens: 0,
		costUsd: 0.000_050_7
	}
};

afterEach(() => vi.unstubAllGlobals());

describe('chat.converse, streamed', () => {
	it('asks for a stream with usage, and hands each content delta up as it arrives', async () => {
		const fetched = answerWith(() => eventStream(sliced(recorded, 4096)));
		const deltas: string[] = [];

		const result = await converse((delta) => deltas.push(delta));

		expect(deltas).toEqual(pieces);
		expect(result).toEqual({ ok: true, value: expectedValue });
		const [url, init] = fetched.mock.calls[0];
		expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
		expect(JSON.parse(String(init.body))).toEqual({
			model,
			messages: input.messages,
			max_tokens: 64,
			usage: { include: true },
			stream: true
		});
	});

	it.each([1, 3, 7, 64])(
		'reads the same answer when the bytes arrive %i at a time',
		async (size) => {
			answerWith(() => eventStream(sliced(recorded, size)));
			const deltas: string[] = [];

			const result = await converse((delta) => deltas.push(delta));

			expect(deltas.join('')).toBe(whole);
			expect(deltas).toEqual(pieces);
			expect(result).toEqual({ ok: true, value: expectedValue });
		}
	);

	it('reads CRLF line endings and a last line with no newline', async () => {
		const crlf = recorded.replace(/\n/g, '\r\n').replace(/\r\n\r\n$/, '');
		answerWith(() => eventStream(sliced(crlf, 50)));
		const deltas: string[] = [];

		const result = await converse((delta) => deltas.push(delta));

		expect(deltas).toEqual(pieces);
		expect(result).toEqual({ ok: true, value: expectedValue });
	});

	it('does not ask for a stream when the caller wants none', async () => {
		const fetched = answerWith(() =>
			Response.json({
				model,
				choices: [{ message: { content: whole } }],
				usage: { prompt_tokens: 412, completion_tokens: 19 }
			})
		);

		const result = await converse();

		expect(result).toMatchObject({ ok: true, value: { text: whole } });
		expect(JSON.parse(String(fetched.mock.calls[0][1].body))).not.toHaveProperty('stream');
	});

	it('accepts one whole JSON body (guardrails buffer the stream) as one piece', async () => {
		answerWith(() =>
			Response.json({
				model,
				choices: [{ message: { content: whole } }],
				usage: {
					prompt_tokens: 412,
					completion_tokens: 19,
					cost: 0.000_050_7,
					prompt_tokens_details: { cached_tokens: 400 }
				}
			})
		);
		const deltas: string[] = [];

		const result = await converse((delta) => deltas.push(delta));

		expect(deltas).toEqual([whole]);
		expect(result).toEqual({ ok: true, value: expectedValue });
	});

	it.each([
		[429, 'rate-limited', true],
		[502, 'unavailable', true],
		['server_error', 'unavailable', true]
	])('maps an error chunk part-way (%s) as the same HTTP error', async (code, expected, retry) => {
		const failing = [
			chunk({ role: 'assistant', content: pieces[0] }),
			chunk({ role: 'assistant', content: pieces[1] }),
			`data: ${JSON.stringify({
				id: 'gen-1765540000-a1B2c3',
				model,
				error: { code, message: 'Provider disconnected' },
				choices: [{ index: 0, delta: { content: '' }, finish_reason: 'error' }]
			})}\n\n`,
			'data: [DONE]\n\n'
		].join('');
		answerWith(() => eventStream(sliced(failing, 4096)));
		const deltas: string[] = [];

		const result = await converse((delta) => deltas.push(delta));

		// The caller saw two pieces; the failure tells it to discard them.
		expect(deltas).toEqual(pieces.slice(0, 2));
		expect(result).toMatchObject({ ok: false, error: { code: expected, retryable: retry } });
	});

	it('fails a stream that ends before the model finished', async () => {
		const cut = [
			chunk({ role: 'assistant', content: pieces[0] }),
			chunk({ role: 'assistant', content: pieces[1] })
		].join('');
		answerWith(() => eventStream(sliced(cut, 4096)));
		const deltas: string[] = [];

		const result = await converse((delta) => deltas.push(delta));

		expect(deltas).toEqual(pieces.slice(0, 2));
		expect(result).toMatchObject({ ok: false, error: { code: 'unavailable', retryable: true } });
	});

	it('fails when the connection drops part-way, and never returns the partial text', async () => {
		answerWith(() => eventStream(sliced(recorded, 256, 768)));
		const deltas: string[] = [];

		const result = await converse((delta) => deltas.push(delta));

		expect(deltas.length).toBeGreaterThan(0);
		expect(deltas.join('')).not.toBe(whole);
		expect(result).toMatchObject({ ok: false, error: { code: 'provider-error' } });
	});

	it('fails on a data line that is not JSON, since what it carried is lost', async () => {
		const broken = [
			chunk({ role: 'assistant', content: pieces[0] }),
			'data: {"choices":[{"delta":{"content":"half\n\n',
			chunk({ role: 'assistant', content: '' }, 'stop'),
			'data: [DONE]\n\n'
		].join('');
		answerWith(() => eventStream(sliced(broken, 4096)));

		const result = await converse(() => {});

		expect(result).toMatchObject({ ok: false, error: { code: 'provider-error' } });
	});

	it('reads an HTTP refusal before any stream as it always did', async () => {
		answerWith(
			() => new Response(JSON.stringify({ error: { message: 'Slow down' } }), { status: 429 })
		);
		const deltas: string[] = [];

		const result = await converse((delta) => deltas.push(delta));

		expect(deltas).toEqual([]);
		expect(result).toMatchObject({ ok: false, error: { code: 'rate-limited' } });
	});

	it('stops reading at [DONE]', async () => {
		const trailing = recorded + chunk({ role: 'assistant', content: ' Ignore me.' });
		answerWith(() => eventStream(sliced(trailing, 4096)));
		const deltas: string[] = [];

		const result = await converse((delta) => deltas.push(delta));

		expect(deltas).toEqual(pieces);
		expect(result).toMatchObject({ ok: true, value: { text: whole } });
	});
});

describe('chat.converse, streamed through the executor', () => {
	const connection: IntegrationConnection = {
		id: 'conn-1',
		organizationId: 'org-1',
		providerId: 'openrouter',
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
	const refused = () => {
		throw new Error('Not used in this test.');
	};
	const deps: IntegrationDependencies = {
		connections: {
			findById: async () => connection,
			listByOrganisation: async () => [connection],
			save: refused,
			updateStatus: refused
		},
		credentials: {
			resolve: async () => ({ apiKey: 'sk-or-tenant' }),
			open: refused,
			seal: refused,
			store: refused,
			delete: refused
		},
		loadProvider: async () => createProvider()
	};
	const request = {
		organizationId: 'org-1',
		connectionId: 'conn-1',
		operationId: 'chat.converse',
		input
	};

	it('streams the declared field and answers the validated whole', async () => {
		answerWith(() => eventStream(sliced(recorded, 33)));
		const deltas: string[] = [];

		const result = await executeOperation(deps, {
			...request,
			onPartial: (delta) => deltas.push(delta)
		});

		expect(deltas.join('')).toBe(whole);
		expect(result).toEqual({ ok: true, value: expectedValue });
	});

	it('is a failure, not a partial answer, when the stream breaks', async () => {
		answerWith(() => eventStream(sliced(recorded, 256, 768)));
		const deltas: string[] = [];

		const result = await executeOperation(deps, {
			...request,
			onPartial: (delta) => deltas.push(delta)
		});

		expect(deltas.length).toBeGreaterThan(0);
		expect(result).toMatchObject({ ok: false, error: { code: 'provider-error' } });
		expect(result).not.toHaveProperty('value');
	});
});
