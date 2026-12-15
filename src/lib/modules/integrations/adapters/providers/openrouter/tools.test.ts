import { afterEach, describe, expect, it, vi } from 'vitest';

import { createValidator } from '$lib/shared/validation';
import { chatConverse } from '../../../domain/ai-generate';
import toolCalled from './fixtures/tool-loop.step1.json';
import searched from './fixtures/web-search.json';
import { createProvider } from './provider';

// `chat.converse` with tools and web search (models stage 1, recall R2): tools as `{ type: 'function',
// function }`, a forced tool as `tool_choice: { type: 'function', function: { name } }`, search as the
// `openrouter:web_search` server tool in `tools` (the model decides whether and how often to search),
// calls back in `message.tool_calls` (streamed as `delta.tool_calls` pieces by index), citations as
// `url_citation` annotations, and searches counted in `usage.server_tool_use_details.web_search_requests`.
// The answers are OpenRouter's real responses (recorded on Sam's key by builder E, 2026-12-15; see
// `recorded.test.ts`), replayed through a stubbed `fetch`. Where a case no recording shows is built
// (two calls interleaved by index, a duplicated source, a step that searched and called), it says so.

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

/** A real call to `lookup_course` (Muse Spark 1.2, recorded 2026-12-15). */
const toolCallResponse = () => Response.json(toolCalled);

/** A real searched answer through the server tool: four searches, one source (recorded 2026-12-15). */
const searchedResponse = () => Response.json(searched);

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
			['required', 'required'],
			[{ name: 'lookup_course' }, { type: 'function', function: { name: 'lookup_course' } }]
		] as const) {
			const fetched = answers(toolCallResponse);
			await converse({ tools: [lookup], toolChoice });
			expect(sent(fetched).tool_choice).toEqual(expected);
		}
	});

	it('sends a step that must answer in text with no tools at all, so no model can refuse it', async () => {
		// Muse Spark 1.2, the default `plan` model on 2026-12-15, answers 400 to any `tool_choice` but
		// `auto` ("`none`, `required`, and named function choices are not currently supported"),
		// although its listing names `tool_choice`. With no tools offered it cannot call one or
		// search, which is what `none` asks; every default-route model answered so (builder E, live).
		const fetched = answers(searchedResponse);

		await converse({ tools: [lookup], toolChoice: 'none', webSearch: {} });

		expect(sent(fetched)).not.toHaveProperty('tools');
		expect(sent(fetched)).not.toHaveProperty('tool_choice');
	});

	it('returns the calls the model made, and the output passes the schema', async () => {
		answers(toolCallResponse);

		const result = await converse({ tools: [lookup], toolChoice: 'auto' });

		expect(result).toMatchObject({
			ok: true,
			value: {
				text: "I'll look up your COMP2041 assignment.",
				toolCalls: [
					{ id: 'call_recorded_1', name: 'lookup_course', arguments: '{"name":"COMP2041"}' }
				]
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

	// Built: no recording interleaves two calls' pieces (`recorded.test.ts` replays a real one-call stream).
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
	const searchTool = { type: 'openrouter:web_search', parameters: { engine: 'native' } };

	it('offers search as the server tool, for the model to use or not, with no cap', async () => {
		const fetched = answers(searchedResponse);

		await converse({ webSearch: {} });

		expect(sent(fetched).tools).toEqual([searchTool]);
		expect(sent(fetched)).not.toHaveProperty('plugins');
		expect(sent(fetched)).not.toHaveProperty('tool_choice');
		expect(JSON.stringify(sent(fetched))).not.toContain('max_uses');
	});

	it('passes a cap on results only when the caller gives one', async () => {
		const fetched = answers(searchedResponse);

		await converse({ webSearch: { maxResults: 3 } });

		expect(sent(fetched).tools).toEqual([
			{ type: 'openrouter:web_search', parameters: { engine: 'native', max_results: 3 } }
		]);
	});

	it('offers it beside the function tools, under the same choice', async () => {
		const fetched = answers(searchedResponse);

		await converse({ tools: [lookup], toolChoice: 'auto', webSearch: {} });

		expect(sent(fetched).tools).toEqual([
			expect.objectContaining({
				type: 'function',
				function: expect.objectContaining({ name: 'lookup_course' })
			}),
			searchTool
		]);
		expect(sent(fetched).tool_choice).toBe('auto');
	});

	it('offers no search when none was asked for', async () => {
		const fetched = answers(searchedResponse);

		await converse({});

		expect(sent(fetched)).not.toHaveProperty('tools');
		expect(sent(fetched)).not.toHaveProperty('plugins');
	});

	it('never hands back a server tool’s own call as one for the caller to run', async () => {
		answers(() =>
			Response.json({
				model,
				choices: [
					{
						finish_reason: 'tool_calls',
						message: {
							content: '',
							tool_calls: [
								{
									id: 'srv_1',
									type: 'openrouter:web_search',
									function: { name: 'openrouter:web_search', arguments: '{"query":"x"}' }
								},
								{
									id: 'toolu_01A',
									type: 'function',
									function: { name: 'lookup_course', arguments: '{"name":"Maths"}' }
								}
							]
						}
					}
				],
				usage: { prompt_tokens: 10, completion_tokens: 2 }
			})
		);

		const result = await converse({ tools: [lookup], webSearch: {} });

		expect(result).toMatchObject({ ok: true, value: { toolCalls: [{ id: 'toolu_01A' }] } });
		expect(result.ok && (result.value as { toolCalls: unknown[] }).toolCalls).toHaveLength(1);
	});

	it('returns the citations once each, and the searches made', async () => {
		// Built from the recording: its one source cited three times, once without a title, beside a
		// second source.
		const [source] = searched.choices[0].message.annotations;
		const untitled = { url: source.url_citation.url };
		const second = { type: 'url_citation', url_citation: { url: 'https://svelte.dev/blog' } };
		const message = {
			...searched.choices[0].message,
			annotations: [source, { ...source, url_citation: untitled }, second, source]
		};
		answers(() => Response.json({ ...searched, choices: [{ ...searched.choices[0], message }] }));

		const result = await converse({ webSearch: {} });

		expect(result).toMatchObject({
			ok: true,
			value: {
				citations: [
					{
						url: 'https://JavaScriptlibraries.com/package/svelte',
						title: 'svelte npm 5.61.0 — Cybernetically enhanced web apps'
					},
					{ url: 'https://svelte.dev/blog' }
				],
				usage: { inputTokens: 10_990, outputTokens: 833, costUsd: 0.010805882, searches: 4 }
			}
		});
		if (result.ok) expect(output.parse(result.value).ok).toBe(true);
	});
	// A streamed search, its source arriving mid-stream: `recorded.test.ts` replays a real one.
});

// Recall R2, seam 1: the loop's return path (assistant `tool_calls`, `{ role: 'tool', tool_call_id }`).
// Built with two calls in one step, which no recording has; `recorded.test.ts` replays a real two-step
// exchange, streamed and not, and checks the request OpenRouter took against what is sent here.
describe('chat.converse sends a tool loop back, on OpenRouter (recall R2)', () => {
	const asked = { role: 'user', content: 'When is the Maths deadline?' };
	const called = {
		role: 'assistant',
		content: '',
		toolCalls: [
			{ id: 'toolu_01A', name: 'lookup_course', arguments: '{"name":"Maths"}' },
			{ id: 'toolu_01B', name: 'lookup_course', arguments: '{"name":"Art"}' }
		]
	};
	const answered = [
		{ role: 'tool', toolCallId: 'toolu_01A', content: '{"key":"course:maths","due":"2027-01-30"}' },
		{ role: 'tool', toolCallId: 'toolu_01B', content: '{"key":"course:art"}' }
	];
	const loop = [{ role: 'system', content: 'You are Scout.' }, asked, called, ...answered];

	const replied = () =>
		Response.json({
			model,
			choices: [{ message: { content: 'Maths is due on 30 January.' }, finish_reason: 'stop' }],
			usage: { prompt_tokens: 520, completion_tokens: 12, cost: 0.000_058 }
		});

	const openRouterLoop = [
		{ role: 'system', content: 'You are Scout.' },
		{ role: 'user', content: 'When is the Maths deadline?' },
		{
			role: 'assistant',
			content: null,
			tool_calls: [
				{
					id: 'toolu_01A',
					type: 'function',
					function: { name: 'lookup_course', arguments: '{"name":"Maths"}' }
				},
				{
					id: 'toolu_01B',
					type: 'function',
					function: { name: 'lookup_course', arguments: '{"name":"Art"}' }
				}
			]
		},
		{
			role: 'tool',
			tool_call_id: 'toolu_01A',
			content: '{"key":"course:maths","due":"2027-01-30"}'
		},
		{ role: 'tool', tool_call_id: 'toolu_01B', content: '{"key":"course:art"}' }
	];

	it('maps the calls and their answers to OpenRouter’s shapes, and reads the reply', async () => {
		const fetched = answers(replied);

		const result = await converse({ messages: loop, tools: [lookup], toolChoice: 'auto' });

		expect(sent(fetched).messages).toEqual(openRouterLoop);
		expect(sent(fetched)).not.toHaveProperty('parallel_tool_calls');
		expect(result).toMatchObject({ ok: true, value: { text: 'Maths is due on 30 January.' } });
	});

	it('keeps an assistant’s words beside its calls, and sends plain turns as before', async () => {
		const fetched = answers(replied);
		const said = { ...called, content: 'Let me check.' };

		await converse({ messages: [asked, said, ...answered, { role: 'assistant', content: 'Hi' }] });

		const [, assistant, , , plain] = sent(fetched).messages as Record<string, unknown>[];
		expect(assistant).toMatchObject({ role: 'assistant', content: 'Let me check.' });
		expect(plain).toEqual({ role: 'assistant', content: 'Hi' });
	});

	it('sends the same loop when streamed', async () => {
		const body = [
			`data: ${JSON.stringify({ model, choices: [{ index: 0, delta: { content: 'Maths: 30 Jan.' }, finish_reason: 'stop' }] })}\n\n`,
			`data: ${JSON.stringify({ model, choices: [], usage: { prompt_tokens: 520, completion_tokens: 6 } })}\n\n`,
			'data: [DONE]\n\n'
		].join('');
		const fetched = answers(
			() => new Response(body, { headers: { 'content-type': 'text/event-stream' } })
		);

		const result = await converse({ messages: loop, tools: [lookup] }, () => {});

		expect(sent(fetched)).toMatchObject({ stream: true, messages: openRouterLoop });
		expect(result).toMatchObject({ ok: true, value: { text: 'Maths: 30 Jan.' } });
	});

	it('refuses a conversation whose tool messages answer no call, without calling OpenRouter', async () => {
		const fetched = answers(replied);

		const result = await converse({ messages: [asked, answered[0]] });

		expect(result).toMatchObject({
			ok: false,
			error: { code: 'invalid-request', retryable: false }
		});
		expect(fetched).not.toHaveBeenCalled();
	});

	// Built: no recorded step both searched and called a function.
	it('keeps the sources and searches of a step that stopped to call tools, and it is not truncated', async () => {
		answers(() =>
			Response.json({
				model,
				choices: [
					{
						finish_reason: 'tool_calls',
						message: {
							content: 'Searching first. ',
							tool_calls: [
								{
									id: 'toolu_01C',
									type: 'function',
									function: { name: 'lookup_course', arguments: '{"name":"Maths"}' }
								}
							],
							annotations: [
								{ type: 'url_citation', url_citation: { url: 'https://example.org/maths' } }
							]
						}
					}
				],
				usage: {
					prompt_tokens: 24_000,
					completion_tokens: 30,
					cost: 0.0124,
					server_tool_use_details: { web_search_requests: 1 }
				}
			})
		);

		const result = await converse({ messages: loop, tools: [lookup], webSearch: {} });

		expect(result).toMatchObject({
			ok: true,
			value: {
				toolCalls: [{ id: 'toolu_01C' }],
				citations: [{ url: 'https://example.org/maths' }],
				usage: { searches: 1 }
			}
		});
		expect(result.ok && result.value).not.toHaveProperty('truncated');
		if (result.ok) expect(output.parse(result.value).ok).toBe(true);
	});
});
