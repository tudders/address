import { describe, expect, it, vi } from 'vitest';

import { aModel } from '../../domain/model.testing';
import type { ModelConnections } from './connections';
import { createConnectionGateway } from './model-gateway';

type Connections = Pick<ModelConnections, 'converse'>;

const haiku = aModel('anthropic/claude-haiku-5.5', {
	pricing: { input: 100_000, output: 500_000, cachedInput: 10_000, cacheWrite: 125_000 }
});

function connections(result: Awaited<ReturnType<Connections['converse']>>) {
	return {
		converse: vi.fn(async (input: Parameters<Connections['converse']>[0]) => {
			void input;
			return result;
		})
	} satisfies Connections;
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

describe('the gateway over a model key', () => {
	it("runs chat.converse on the agent's sealed key and keeps the provider's reported cost", async () => {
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
		const gateway = createConnectionGateway(wire);

		const answer = await gateway.complete(request);

		expect(answer).toEqual({
			ok: true,
			text: 'Hi.',
			tokens: { inputTokens: 12, outputTokens: 3, cachedInputTokens: 0, cacheWriteTokens: 0 },
			reportedCostMicroUsd: 3,
			servedBy: 'anthropic/claude-haiku-5.5',
			// Recall R2: none made, none cited, no searches reported.
			toolCalls: [],
			citations: [],
			searches: null
		});
		expect(wire.converse).toHaveBeenCalledWith(
			expect.objectContaining({
				sealed: 'sealed-conn-1',
				model: haiku.id,
				maxTokens: 1_024,
				// Labels for a gateway's logs, and the list's price as USD per token.
				trace: { agent: 'scout', task: 'reply', cause: 'message-1' },
				price: { inputUsdPerToken: 0.000_000_1, outputUsdPerToken: 0.000_000_5 }
			})
		);
	});

	it('passes the fitted reasoning effort down, and none when there is none', async () => {
		const value = {
			text: '{"items":[]}',
			model: haiku.id,
			usage: { inputTokens: 12, outputTokens: 3, cachedInputTokens: 0, cacheWriteTokens: 0 }
		};
		const wire = connections({ ok: true, value });
		const gateway = createConnectionGateway(wire);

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
		const gateway = createConnectionGateway(wire);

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
			converse: vi.fn(async (input: Parameters<Connections['converse']>[0]) => {
				input.onPartial?.('Hi ');
				input.onPartial?.('there.');
				return { ok: true as const, value };
			})
		} satisfies Connections;
		const heard: string[] = [];

		const answer = await createConnectionGateway(wire).complete({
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
		await createConnectionGateway(wire).complete(request);
		expect(wire.converse.mock.calls[0]).toHaveLength(1);
		expect(wire.converse.mock.calls[0][0]).not.toHaveProperty('onPartial');
	});

	it('passes on a failure after partials, so the caller discards them', async () => {
		const wire = {
			converse: vi.fn(async (input: Parameters<Connections['converse']>[0]) => {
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
		} satisfies Connections;
		const heard: string[] = [];

		const answer = await createConnectionGateway(wire).complete({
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

	it("leaves the cost to the list's prices when the provider reports none", async () => {
		const gateway = createConnectionGateway(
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
		const gateway = createConnectionGateway(wire);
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
		const gateway = createConnectionGateway(
			connections({ ok: false, error: { code, message: 'nope', retryable: false } })
		);
		expect(await gateway.complete(request)).toMatchObject({ ok: false, kind });
	});

	it('sends the tools, the choice, and a loop back, and reads the calls and sources (recall R2)', async () => {
		const wire = connections({
			ok: true,
			value: {
				text: '',
				model: haiku.id,
				toolCalls: [{ id: 'c2', name: 'claims', arguments: '{"subject":"course:art"}' }],
				citations: [{ url: 'https://example.org/maths', title: 'Deadlines' }],
				usage: {
					inputTokens: 900,
					outputTokens: 20,
					cachedInputTokens: 0,
					cacheWriteTokens: 0,
					searches: 1
				}
			}
		});
		const tools = [{ name: 'claims', description: 'Facts.', parameters: { type: 'object' } }];
		const messages = [
			{ role: 'user' as const, content: 'When is Maths due?' },
			{
				role: 'assistant' as const,
				content: '',
				toolCalls: [{ id: 'c1', name: 'claims', arguments: '{"subject":"course:maths"}' }]
			},
			{ role: 'tool' as const, toolCallId: 'c1', content: '{"rows":[]}' }
		];

		const answer = await createConnectionGateway(wire).complete({
			...request,
			messages,
			tools,
			toolChoice: 'auto'
		});

		expect(wire.converse.mock.calls[0][0]).toMatchObject({ messages, tools, toolChoice: 'auto' });
		expect(answer).toMatchObject({
			ok: true,
			toolCalls: [{ id: 'c2', name: 'claims', arguments: '{"subject":"course:art"}' }],
			citations: [{ url: 'https://example.org/maths', title: 'Deadlines' }],
			searches: 1
		});
	});

	it('sends no tools and no choice when none are offered', async () => {
		const wire = connections({
			ok: true,
			value: {
				text: 'Hi.',
				model: haiku.id,
				usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, cacheWriteTokens: 0 }
			}
		});

		await createConnectionGateway(wire).complete({ ...request, toolChoice: 'none' });

		expect(wire.converse.mock.calls[0][0]).not.toHaveProperty('tools');
		expect(wire.converse.mock.calls[0][0]).not.toHaveProperty('toolChoice');
	});

	it('offers web search with the provider’s defaults, and only when asked', async () => {
		const value = {
			text: 'Hi.',
			model: haiku.id,
			usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, cacheWriteTokens: 0 }
		};
		const wire = connections({ ok: true, value });
		const gateway = createConnectionGateway(wire);

		await gateway.complete({ ...request, webSearch: true });
		await gateway.complete(request);

		expect(wire.converse.mock.calls[0][0]).toMatchObject({ webSearch: {} });
		expect(wire.converse.mock.calls[1][0]).not.toHaveProperty('webSearch');
	});
});
