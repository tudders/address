import { describe, expect, it, vi } from 'vitest';

import { createOpenRouterCatalogue, models, recommended } from './catalogue';
import { createOpenRouterGateway, type OpenRouterConnections } from './model-gateway';

const catalogue = createOpenRouterCatalogue();
const haiku = catalogue.find('anthropic/claude-haiku-5.5')!;

function connections(result: Awaited<ReturnType<OpenRouterConnections['converse']>>) {
	return {
		converse: vi.fn(async (input: Parameters<OpenRouterConnections['converse']>[0]) => {
			void input;
			return result;
		})
	} satisfies OpenRouterConnections;
}

const key = { connectionId: 'conn-1', label: 'Personal', sealed: 'sealed-conn-1' };

const request = {
	organizationId: 'org-1',
	trace: { agent: 'scout', task: 'reply', causeId: 'message-1' },
	model: haiku,
	messages: [{ role: 'user' as const, content: 'hello' }],
	maxOutputTokens: 1_024,
	requestId: 'r-1',
	key
};

describe('the OpenRouter gateway', () => {
	it("runs chat.converse on the agent's sealed key and keeps OpenRouter's cost", async () => {
		const wire = connections({
			ok: true,
			value: {
				text: 'Hi.',
				model: 'anthropic/claude-haiku-5.5',
				usage: {
					inputTokens: 12,
					outputTokens: 3,
					cachedInputTokens: 0,
					cacheWriteTokens: 0,
					costUsd: 0.000_002_7
				}
			}
		});
		const gateway = createOpenRouterGateway(wire);

		const answer = await gateway.complete(request);

		expect(answer).toEqual({
			ok: true,
			text: 'Hi.',
			tokens: { inputTokens: 12, outputTokens: 3, cachedInputTokens: 0, cacheWriteTokens: 0 },
			reportedCostMicroUsd: 3,
			servedBy: 'anthropic/claude-haiku-5.5'
		});
		expect(wire.converse).toHaveBeenCalledWith(
			expect.objectContaining({
				sealed: 'sealed-conn-1',
				model: haiku.id,
				maxTokens: 1_024,
				// Labels for the AI Gateway's logs, and the catalogue's price as USD per token.
				trace: { agent: 'scout', task: 'reply', cause: 'message-1' },
				price: { inputUsdPerToken: 0.000_000_1, outputUsdPerToken: 0.000_000_5 }
			})
		);
	});

	it('passes the task’s reasoning effort down, and none when the task sets none', async () => {
		const value = {
			text: '{"items":[]}',
			model: haiku.id,
			usage: { inputTokens: 12, outputTokens: 3, cachedInputTokens: 0, cacheWriteTokens: 0 }
		};
		const wire = connections({ ok: true, value });
		const gateway = createOpenRouterGateway(wire);

		await gateway.complete({ ...request, reasoning: 'none' });
		await gateway.complete(request);

		expect(wire.converse.mock.calls[0][0]).toMatchObject({ reasoning: 'none' });
		expect(wire.converse.mock.calls[1][0]).not.toHaveProperty('reasoning');
	});

	it('fails an answer cut off at the token limit, as paid for and worth another model', async () => {
		// Haiku 5.5 on a 20-item extraction, left to reason (recall R1's evaluation): all 4,096 tokens
		// went to reasoning and the text was empty.
		const wire = connections({
			ok: true,
			value: {
				text: '',
				model: haiku.id,
				truncated: true,
				usage: {
					inputTokens: 3_186,
					outputTokens: 4_096,
					cachedInputTokens: 0,
					cacheWriteTokens: 0,
					costUsd: 0.002_367
				}
			}
		});
		const gateway = createOpenRouterGateway(wire);

		const answer = await gateway.complete(request);

		expect(answer).toEqual({
			ok: false,
			kind: 'truncated',
			message: expect.any(String),
			retryable: true,
			reportedCostMicroUsd: 2_367
		});
	});

	it('streams through the executor: `onText` goes down as `onPartial`, and is not called again', async () => {
		const value = {
			text: 'Hi there.',
			model: haiku.id,
			usage: { inputTokens: 12, outputTokens: 3, cachedInputTokens: 0, cacheWriteTokens: 0 }
		};
		const wire = {
			converse: vi.fn(async (input: Parameters<OpenRouterConnections['converse']>[0]) => {
				input.onPartial?.('Hi ');
				input.onPartial?.('there.');
				return { ok: true as const, value };
			})
		} satisfies OpenRouterConnections;
		const heard: string[] = [];

		const answer = await createOpenRouterGateway(wire).complete({
			...request,
			onText: (delta) => heard.push(delta)
		});

		// Only what the executor streamed: the whole text is not repeated as a last piece.
		expect(heard).toEqual(['Hi ', 'there.']);
		expect(answer).toMatchObject({ ok: true, text: 'Hi there.' });
	});

	it('asks for no stream when nobody listens', async () => {
		const wire = connections({
			ok: true,
			value: {
				text: 'Hi.',
				model: haiku.id,
				usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, cacheWriteTokens: 0 }
			}
		});
		await createOpenRouterGateway(wire).complete(request);
		expect(wire.converse.mock.calls[0]).toHaveLength(1);
		expect(wire.converse.mock.calls[0][0]).not.toHaveProperty('onPartial');
	});

	it('passes on a failure after partials, so the caller discards them', async () => {
		const wire = {
			converse: vi.fn(async (input: Parameters<OpenRouterConnections['converse']>[0]) => {
				input.onPartial?.('Half ');
				return {
					ok: false as const,
					error: {
						code: 'provider-error',
						message: 'The stream did not match the result.',
						retryable: false
					}
				};
			})
		} satisfies OpenRouterConnections;
		const heard: string[] = [];

		const answer = await createOpenRouterGateway(wire).complete({
			...request,
			onText: (delta) => heard.push(delta)
		});

		expect(heard).toEqual(['Half ']);
		expect(answer).toEqual({
			ok: false,
			kind: 'error',
			message: 'The stream did not match the result.',
			retryable: false
		});
	});

	it('leaves the cost to the catalogue when OpenRouter reports none', async () => {
		const gateway = createOpenRouterGateway(
			connections({
				ok: true,
				value: {
					text: 'Hi.',
					model: haiku.id,
					usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, cacheWriteTokens: 0 }
				}
			})
		);
		expect(await gateway.complete(request)).toMatchObject({ ok: true, reportedCostMicroUsd: null });
	});

	it('says there is no key when the agent has none, and looks nothing up', async () => {
		const wire = connections({ ok: true, value: {} });
		const gateway = createOpenRouterGateway(wire);
		expect(await gateway.complete({ ...request, key: null })).toMatchObject({
			ok: false,
			kind: 'no_key'
		});
		expect(wire.converse).not.toHaveBeenCalled();
	});

	it.each([
		['authentication', 'key_rejected'],
		['rate-limited', 'rate_limited'],
		['unavailable', 'unavailable'],
		['invalid-request', 'rejected'],
		['blocked', 'screened'],
		['provider-error', 'error']
	])('translates an integrations %s failure into %s', async (code, kind) => {
		const gateway = createOpenRouterGateway(
			connections({ ok: false, error: { code, message: 'nope', retryable: false } })
		);
		expect(await gateway.complete(request)).toMatchObject({ ok: false, kind });
	});
});

describe('the OpenRouter catalogue', () => {
	it('can price every model it recommends', () => {
		for (const chain of Object.values(recommended)) {
			for (const id of chain) expect(catalogue.find(id), id).toBeDefined();
		}
		expect(recommended.reply?.length).toBeGreaterThan(0);
	});

	it('plans on Haiku 5.5 first, with Sonnet 5.5 kept as the last fallback (agents stage 6)', () => {
		expect(recommended.plan).toEqual([
			'anthropic/claude-haiku-5.5',
			'google/gemini-3.8-flash',
			'anthropic/claude-sonnet-5.5'
		]);
	});

	it('quotes prices as micro-USD per million tokens', () => {
		expect(haiku.pricing).toMatchObject({ input: 100_000, output: 500_000, cachedInput: 10_000 });
		expect(new Set(models.map((model) => model.id)).size).toBe(models.length);
	});
});
