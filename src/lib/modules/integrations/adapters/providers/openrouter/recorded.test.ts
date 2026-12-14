import { afterEach, describe, expect, it, vi } from 'vitest';

import { createValidator } from '$lib/shared/validation';
import { chatConverse } from '../../../domain/ai-generate';
import webSearch from './fixtures/web-search.json';
import toolCallStream from './fixtures/tool-call.stream.txt?raw';
import { createProvider } from './provider';

// `chat.converse` against responses OpenRouter really sent (models stage 1 live proof, 2026-12-14,
// `scripts/models-live-proof.ts`): a forced tool call, streamed, and a native web search. Ids are
// scrubbed and the search answer's text is trimmed; every field shape is as it came.

afterEach(() => {
	vi.unstubAllGlobals();
});

const context = {
	organizationId: 'org-1',
	connectionId: 'conn-1',
	credentials: { apiKey: 'sk-or-tenant' }
};
const output = createValidator(chatConverse.output);

const getTime = {
	name: 'get_time',
	description: 'The current time in an IANA time zone.',
	parameters: {
		type: 'object',
		properties: { timeZone: { type: 'string' } },
		required: ['timeZone']
	}
};

describe('OpenRouter chat.converse on recorded responses', () => {
	it('assembles a streamed tool call from its pieces', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(
				async () =>
					new Response(toolCallStream, { headers: { 'content-type': 'text/event-stream' } })
			)
		);
		const pieces: string[] = [];
		const answer = await createProvider().operations['chat.converse'](
			{ ...context, onPartial: (piece) => pieces.push(piece) },
			{
				model: 'openai/gpt-6.1-terra',
				messages: [{ role: 'user', content: 'What time is it in Tokyo right now? Use the tool.' }],
				maxTokens: 400,
				tools: [getTime],
				toolChoice: 'required'
			}
		);

		expect(answer).toMatchObject({
			ok: true,
			value: {
				text: '',
				model: 'openai/gpt-6.1-terra',
				toolCalls: [
					{ id: 'call_recorded', name: 'get_time', arguments: '{"timeZone":"Asia/Tokyo"}' }
				],
				usage: { inputTokens: 73, outputTokens: 22, costUsd: 0.000183 }
			}
		});
		expect(pieces).toEqual([]);
		expect(output.parse(answer.ok ? answer.value : null).ok).toBe(true);
	});

	it('reads citations and the number of searches from a web search', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => Response.json(webSearch))
		);
		const answer = await createProvider().operations['chat.converse'](context, {
			model: 'openai/gpt-6.1-terra',
			messages: [{ role: 'user', content: 'What is the top headline on bbc.co.uk/news today?' }],
			maxTokens: 600,
			webSearch: { maxResults: 3 }
		});

		expect(answer).toMatchObject({
			ok: true,
			value: {
				citations: [
					{
						url: 'https://clickmarlow.co.uk/ii/about/rss/?q=bbc',
						title: 'Local Headlines | clickmarlow.co.uk'
					}
				],
				// The search price is in `cost`: tokens came to $0.032, three searches at $0.01 each.
				usage: {
					inputTokens: 29_306,
					outputTokens: 317,
					cacheWriteTokens: 4_463,
					costUsd: 0.06200675,
					searches: 3
				}
			}
		});
		expect(output.parse(answer.ok ? answer.value : null).ok).toBe(true);
	});
});
