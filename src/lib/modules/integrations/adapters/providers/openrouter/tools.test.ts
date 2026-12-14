import { afterEach, describe, expect, it, vi } from 'vitest';

import { createValidator } from '$lib/shared/validation';
import { chatConverse } from '../../../domain/ai-generate';
import { createProvider } from './provider';

// `chat.converse` with tools and web search (models stage 1), against OpenRouter's documented shapes:
// tools as `{ type: 'function', function }`, a forced tool as `tool_choice: { type: 'function',
// function: { name } }`, native search as the `web` plugin with `engine: 'native'`, calls back in
// `message.tool_calls` (streamed as `delta.tool_calls` pieces by index), citations as `url_citation`
// annotations, and searches counted in `usage.server_tool_use_details.web_search_requests`.
// Responses are recorded shapes replayed through a stubbed `fetch`.

afterEach(() => {
	vi.unstubAllGlobals();
});

const model = 'anthropic/claude-haiku-5.5';
const context = {
	organizationId: 'org-1',
	connectionId: 'conn-1',
	credentials: { apiKey: 'sk-or-tenant' }
};
const messages = [{ role: 'user', content: 'When is the Maths deadline?' }];
const output = createValidator(chatConverse.output);

const lookup = {
	name: 'lookup_course',
	description: 'Find a course by name.',
	parameters: {
		type: 'object',
		required: ['name'],
		properties: { name: { type: 'string' } }
	}
};

function answers(response: () => Response) {
	const fetched = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () =>
		response()
	);
	vi.stubGlobal('fetch', fetched);
	return fetched;
}

const sent = (fetched: ReturnType<typeof answers>) =>
	JSON.parse(String(fetched.mock.calls[0][1].body)) as Record<string, unknown>;

const converse = (input: Record<string, unknown>, onPartial?: (delta: string) => void) =>
	createProvider().operations['chat.converse'](
		{ ...context, onPartial },
		{ model, messages, maxTokens: 1_024, ...input }
	);

const toolCallResponse = () =>
	Response.json({
		id: 'gen-1765550000-T00l',
		model,
		object: 'chat.completion',
		choices: [
			{
				index: 0,
				finish_reason: 'tool_calls',
				native_finish_reason: 'tool_use',
				message: {
					role: 'assistant',
					content: '',
					tool_calls: [
						{
							id: 'toolu_01A',
							index: 0,
							type: 'function',
							function: { name: 'lookup_course', arguments: '{"name":"Maths"}' }
						}
					]
				}
			}
		],
		usage: { prompt_tokens: 380, completion_tokens: 41, total_tokens: 421, cost: 0.000_058_5 }
	});

const searchedResponse = () =>
	Response.json({
		id: 'gen-1765550100-W3b',
		model,
		object: 'chat.completion',
		choices: [
			{
				index: 0,
				finish_reason: 'stop',
				message: {
					role: 'assistant',
					content: 'The deadline is 30 January [example.org](https://example.org/maths).',
					annotations: [
						{
							type: 'url_citation',
							url_citation: {
								url: 'https://example.org/maths',
								title: 'Maths coursework deadlines',
								content: 'Coursework is due on 30 January.',
								start_index: 16,
								end_index: 26
							}
						},
						{
							type: 'url_citation',
							url_citation: {
								url: 'https://example.org/maths',
								title: 'Maths coursework deadlines'
							}
						},
						{ type: 'url_citation', url_citation: { url: 'https://example.org/calendar' } }
					]
				}
			}
		],
		usage: {
			prompt_tokens: 2_410,
			completion_tokens: 60,
			total_tokens: 2_470,
			cost: 0.010_271,
			server_tool_use_details: {
				web_search_requests: 1,
				tool_calls_requested: 1,
				tool_calls_executed: 1
			}
		}
	});

describe('chat.converse with tools, on OpenRouter', () => {
	it('sends tools in OpenRouter’s function shape', async () => {
		const fetched = answers(toolCallResponse);

		await converse({ tools: [lookup] });

		expect(sent(fetched).tools).toEqual([
			{
				type: 'function',
				function: {
					name: 'lookup_course',
					description: 'Find a course by name.',
					parameters: lookup.parameters
				}
			}
		]);
		expect(sent(fetched)).not.toHaveProperty('tool_choice');
	});

	it('sends the tool choice by word, or forces one tool by name', async () => {
		for (const [toolChoice, expected] of [
			['auto', 'auto'],
			['none', 'none'],
			['required', 'required'],
			[{ name: 'lookup_course' }, { type: 'function', function: { name: 'lookup_course' } }]
		] as const) {
			const fetched = answers(toolCallResponse);
			await converse({ tools: [lookup], toolChoice });
			expect(sent(fetched).tool_choice).toEqual(expected);
		}
	});

	it('returns the calls the model made, and the output passes the schema', async () => {
		answers(toolCallResponse);

		const result = await converse({ tools: [lookup], toolChoice: 'required' });

		expect(result).toMatchObject({
			ok: true,
			value: {
				text: '',
				toolCalls: [{ id: 'toolu_01A', name: 'lookup_course', arguments: '{"name":"Maths"}' }]
			}
		});
		if (result.ok) expect(output.parse(result.value).ok).toBe(true);
	});

	it('says nothing of tools when none were called', async () => {
		answers(() =>
			Response.json({
				model,
				choices: [{ message: { content: 'Hi' }, finish_reason: 'stop' }],
				usage: { prompt_tokens: 3, completion_tokens: 1 }
			})
		);

		const result = await converse({});

		expect(result.ok && result.value).not.toHaveProperty('toolCalls');
		expect(result.ok && result.value).not.toHaveProperty('citations');
		expect(result.ok && (result.value as { usage: object }).usage).not.toHaveProperty('searches');
	});

	it('gathers streamed tool calls from their pieces', async () => {
		const chunk = (delta: Record<string, unknown>, finish: string | null = null) =>
			`data: ${JSON.stringify({ model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
		const call = (piece: Record<string, unknown>) => ({ tool_calls: [piece] });
		const body = [
			': OPENROUTER PROCESSING\n\n',
			chunk({ role: 'assistant', content: 'Checking. ' }),
			chunk(
				call({
					index: 0,
					id: 'toolu_01A',
					type: 'function',
					function: { name: 'lookup_course', arguments: '' }
				})
			),
			chunk(call({ index: 0, function: { arguments: '{"name":' } })),
			chunk(
				call({
					index: 1,
					id: 'toolu_01B',
					type: 'function',
					function: { name: 'lookup_course', arguments: '{"name":"Art"}' }
				})
			),
			chunk(call({ index: 0, function: { arguments: '"Maths"}' } })),
			chunk({ content: '' }, 'tool_calls'),
			`data: ${JSON.stringify({ model, choices: [], usage: { prompt_tokens: 380, completion_tokens: 52 } })}\n\n`,
			'data: [DONE]\n\n'
		].join('');
		const fetched = answers(
			() => new Response(body, { headers: { 'content-type': 'text/event-stream' } })
		);
		const deltas: string[] = [];

		const result = await converse({ tools: [lookup] }, (delta) => deltas.push(delta));

		expect(sent(fetched).stream).toBe(true);
		expect(deltas).toEqual(['Checking. ']);
		expect(result).toMatchObject({
			ok: true,
			value: {
				text: 'Checking. ',
				toolCalls: [
					{ id: 'toolu_01A', name: 'lookup_course', arguments: '{"name":"Maths"}' },
					{ id: 'toolu_01B', name: 'lookup_course', arguments: '{"name":"Art"}' }
				]
			}
		});
		if (result.ok) expect(output.parse(result.value).ok).toBe(true);
	});
});

describe('chat.converse with web search, on OpenRouter', () => {
	it('asks for the model’s native search through the web plugin', async () => {
		const fetched = answers(searchedResponse);

		await converse({ webSearch: { maxResults: 3 } });
		expect(sent(fetched).plugins).toEqual([{ id: 'web', engine: 'native', max_results: 3 }]);

		const again = answers(searchedResponse);
		await converse({ webSearch: {} });
		expect(sent(again).plugins).toEqual([{ id: 'web', engine: 'native' }]);
	});

	it('sends no plugin when no search was asked for', async () => {
		const fetched = answers(searchedResponse);

		await converse({});

		expect(sent(fetched)).not.toHaveProperty('plugins');
	});

	it('returns the citations once each, and the searches made', async () => {
		answers(searchedResponse);

		const result = await converse({ webSearch: {} });

		expect(result).toMatchObject({
			ok: true,
			value: {
				citations: [
					{ url: 'https://example.org/maths', title: 'Maths coursework deadlines' },
					{ url: 'https://example.org/calendar' }
				],
				usage: { inputTokens: 2_410, outputTokens: 60, costUsd: 0.010_271, searches: 1 }
			}
		});
		if (result.ok) expect(output.parse(result.value).ok).toBe(true);
	});

	it('gathers citations and searches from a streamed answer', async () => {
		const chunk = (delta: Record<string, unknown>, finish: string | null = null) =>
			`data: ${JSON.stringify({ model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
		const body = [
			chunk({ role: 'assistant', content: 'The deadline is ' }),
			chunk({ content: '30 January.' }),
			chunk(
				{
					content: '',
					annotations: [
						{
							type: 'url_citation',
							url_citation: { url: 'https://example.org/maths', title: 'Maths deadlines' }
						}
					]
				},
				'stop'
			),
			`data: ${JSON.stringify({
				model,
				choices: [],
				usage: {
					prompt_tokens: 2_410,
					completion_tokens: 9,
					server_tool_use_details: { web_search_requests: 2 }
				}
			})}\n\n`,
			'data: [DONE]\n\n'
		].join('');
		answers(() => new Response(body, { headers: { 'content-type': 'text/event-stream' } }));
		const deltas: string[] = [];

		const result = await converse({ webSearch: {} }, (delta) => deltas.push(delta));

		expect(deltas.join('')).toBe('The deadline is 30 January.');
		expect(result).toMatchObject({
			ok: true,
			value: {
				text: 'The deadline is 30 January.',
				citations: [{ url: 'https://example.org/maths', title: 'Maths deadlines' }],
				usage: { searches: 2 }
			}
		});
	});
});
