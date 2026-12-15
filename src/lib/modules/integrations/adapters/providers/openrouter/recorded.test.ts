import { afterEach, describe, expect, it, vi } from 'vitest';

import { createValidator } from '$lib/shared/validation';
import { chatConverse, type ConverseInput } from '../../../domain/ai-generate';
import noSearch from './fixtures/no-search.json';
import toolCallStream from './fixtures/tool-call.stream.txt?raw';
import loopStep1 from './fixtures/tool-loop.step1.json';
import loopStep1Request from './fixtures/tool-loop.step1.request.json';
import loopStep1Stream from './fixtures/tool-loop.step1.stream.txt?raw';
import loopStep2 from './fixtures/tool-loop.step2.json';
import loopStep2Request from './fixtures/tool-loop.step2.request.json';
import loopStep2Stream from './fixtures/tool-loop.step2.stream.txt?raw';
import webSearch from './fixtures/web-search.json';
import webSearchRequest from './fixtures/web-search.request.json';
import webSearchStream from './fixtures/web-search.stream.txt?raw';
import { createProvider } from './provider';

// `chat.converse` against responses OpenRouter really sent. Each `*.request.json` is the body this
// provider sent for that response, so a test that sends the same input proves the request OpenRouter
// accepted is the one we still build. Ids are scrubbed (generations, tool calls, the model's encrypted
// reasoning); every other field is as it came.
//
// - `tool-call.stream.txt`: models stage 1's live proof (2026-12-14, `scripts/models-live-proof.ts`),
//   a forced tool call, streamed, on gpt-6.1-terra.
// - The rest: recall R2's proof (builder E, 2026-12-15) on `meta/muse-spark-1.2-contributor`, the
//   default `plan` model on Sam's key that day (cheapest first: $0.10 / $0.20 a million, $0.0025 a
//   search). Web search is the `openrouter:web_search` server tool, which the model uses or not.

afterEach(() => {
	vi.unstubAllGlobals();
});

const context = {
	organizationId: 'org-1',
	connectionId: 'conn-1',
	credentials: { apiKey: 'sk-or-tenant' }
};
const output = createValidator(chatConverse.output);
const model = 'meta/muse-spark-1.2-contributor';
const system = {
	role: 'system' as const,
	content:
		'You are Scout, an agent working for your owner. Use the tools when they help. Answer briefly.'
};

/** Answers every call with `body`: JSON, or a recorded event stream. */
function replay(...bodies: (object | string)[]) {
	const fetched = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => {
		const body = bodies.shift();
		return typeof body === 'string'
			? new Response(body, { headers: { 'content-type': 'text/event-stream' } })
			: Response.json(body);
	});
	vi.stubGlobal('fetch', fetched);
	return (call: number) => JSON.parse(String(fetched.mock.calls[call][1].body)) as unknown;
}

const converse = (input: ConverseInput, onPartial?: (piece: string) => void) =>
	createProvider().operations['chat.converse']({ ...context, onPartial }, input);

describe('OpenRouter chat.converse on recorded responses', () => {
	const getTime = {
		name: 'get_time',
		description: 'The current time in an IANA time zone.',
		parameters: {
			type: 'object',
			properties: { timeZone: { type: 'string' } },
			required: ['timeZone']
		}
	};

	it('assembles a streamed tool call from its pieces', async () => {
		replay(toolCallStream);
		const pieces: string[] = [];
		const answer = await converse(
			{
				model: 'openai/gpt-6.1-terra',
				messages: [{ role: 'user', content: 'What time is it in Tokyo right now? Use the tool.' }],
				maxTokens: 400,
				tools: [getTime],
				toolChoice: 'required'
			},
			(piece) => pieces.push(piece)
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
});

describe('OpenRouter web search as a server tool, recorded (recall R2)', () => {
	const asked = (content: string): ConverseInput => ({
		model,
		messages: [system, { role: 'user', content }],
		maxTokens: 2_048,
		reasoning: 'low',
		webSearch: {}
	});
	const svelte =
		'Search the web: what is the latest stable version of the Svelte JavaScript framework? One sentence, with the source.';

	it('lets the model answer without searching when the question needs no web', async () => {
		const sent = replay(noSearch);

		const answer = await converse(asked('What is 17 times 23?'));

		// Search was offered (the server tool is in `tools`), and the model chose not to: no
		// citations, no `server_tool_use_details`, so no `searches` at all.
		expect(sent(0)).toMatchObject({
			tools: [{ type: 'openrouter:web_search', parameters: { engine: 'native' } }]
		});
		expect(answer).toMatchObject({
			ok: true,
			value: { text: '391', usage: { inputTokens: 1_062, outputTokens: 171, costUsd: 0.0001404 } }
		});
		expect(answer.ok && answer.value).not.toHaveProperty('citations');
		expect(answer.ok && (answer.value as { usage: object }).usage).not.toHaveProperty('searches');
	});

	it('sends the request OpenRouter accepted, and reads the sources and searches of the answer', async () => {
		const sent = replay(webSearch);

		const answer = await converse(asked(svelte));

		expect(sent(0)).toEqual(webSearchRequest);
		expect(answer).toMatchObject({
			ok: true,
			value: {
				text: expect.stringContaining('5.61.1'),
				citations: [
					{
						url: 'https://JavaScriptlibraries.com/package/svelte',
						title: 'svelte npm 5.61.0 — Cybernetically enhanced web apps'
					}
				],
				// Four searches at $0.0025 are $0.01 of the $0.0108 OpenRouter reported; the tokens the
				// rest. The search results are in the prompt tokens (1,062 when it did not search).
				usage: {
					inputTokens: 10_990,
					outputTokens: 833,
					cachedInputTokens: 4_691,
					costUsd: 0.010805882,
					searches: 4
				}
			}
		});
		expect(output.parse(answer.ok ? answer.value : null).ok).toBe(true);
	});

	it('streamed: the words arrive as deltas, the source mid-stream in an empty delta, the searches in the last chunk', async () => {
		// Where the annotation came: in its own `delta` with `content: ''`, between two pieces of text,
		// before the finish; `web_search_requests` only on the final usage chunk.
		const lines = webSearchStream.split('\n').filter((line) => line.startsWith('data: {'));
		const annotated = lines.findIndex((line) => line.includes('"annotations"'));
		const finished = lines.findIndex((line) => line.includes('"finish_reason":"stop"'));
		expect(annotated).toBeGreaterThan(0);
		expect(annotated).toBeLessThan(finished);
		expect(lines.at(-1)).toContain('"web_search_requests":3');
		const sent = replay(webSearchStream);
		const pieces: string[] = [];

		const answer = await converse(asked(svelte), (piece) => pieces.push(piece));

		expect(sent(0)).toMatchObject({ stream: true, tools: webSearchRequest.tools });
		expect(pieces.length).toBeGreaterThan(1);
		expect(answer).toMatchObject({
			ok: true,
			value: {
				text: pieces.join(''),
				citations: [{ url: 'https://JavaScriptlibraries.com/package/svelte' }],
				usage: { inputTokens: 9_737, outputTokens: 501, costUsd: 0.008114182, searches: 3 }
			}
		});
		expect(output.parse(answer.ok ? answer.value : null).ok).toBe(true);
	});
});

describe('OpenRouter tool loop, recorded: a call, its answer, the reply (recall R2)', () => {
	const lookup = {
		name: 'lookup_course',
		description:
			'Find a course the owner is enrolled in, by its code or name. Returns its assessments.',
		parameters: {
			type: 'object',
			required: ['name'],
			additionalProperties: false,
			properties: { name: { type: 'string', description: 'A course code or name' } }
		}
	};
	const asked = {
		role: 'user' as const,
		content: 'When is my COMP2041 assignment due? Use the tool.'
	};
	const base = {
		model,
		maxTokens: 2_048,
		reasoning: 'low' as const,
		tools: [lookup],
		toolChoice: 'auto' as const
	};
	const course = JSON.stringify({
		key: 'course:comp2041',
		label: 'COMP2041 Software Construction',
		assessments: [{ name: 'Assignment 2', due: '2026-07-14' }]
	});

	/** Step 2's messages: the question, the model's own words and calls, and each call's answer. */
	function answering(step1: {
		text: string;
		toolCalls?: { id: string; name: string; arguments: string }[];
	}) {
		return [
			system,
			asked,
			{ role: 'assistant' as const, content: step1.text, toolCalls: step1.toolCalls },
			...(step1.toolCalls ?? []).map((call) => ({
				role: 'tool' as const,
				toolCallId: call.id,
				content: course
			}))
		];
	}

	it('sends each step as OpenRouter took it, and reads the call, then the reply', async () => {
		const sent = replay(loopStep1, loopStep2);

		const first = await converse({ ...base, messages: [system, asked] });

		expect(sent(0)).toEqual(loopStep1Request);
		expect(first).toMatchObject({
			ok: true,
			value: {
				// The model said a few words before its call; a step that stops to call is not truncated.
				text: "I'll look up your COMP2041 assignment.",
				toolCalls: [
					{ id: 'call_recorded_1', name: 'lookup_course', arguments: '{"name":"COMP2041"}' }
				],
				usage: { inputTokens: 596, outputTokens: 107, costUsd: 0.000069926 }
			}
		});
		if (!first.ok) throw new Error('expected the call');
		expect(first.value).not.toHaveProperty('truncated');
		expect(output.parse(first.value).ok).toBe(true);

		const second = await converse({
			...base,
			messages: answering(first.value as Parameters<typeof answering>[0])
		});

		expect(sent(1)).toEqual(loopStep2Request);
		expect(second).toMatchObject({
			ok: true,
			value: {
				text: 'Your COMP2041 Software Construction Assignment 2 is due on **2026-07-14**.',
				usage: { inputTokens: 719, outputTokens: 177, cachedInputTokens: 497 }
			}
		});
		expect(second.ok && second.value).not.toHaveProperty('toolCalls');
	});

	it('streamed: the words before the call are relayed, the call is gathered, then the reply streams', async () => {
		const sent = replay(loopStep1Stream, loopStep2Stream);
		const pieces: string[] = [];

		const first = await converse({ ...base, messages: [system, asked] }, (piece) =>
			pieces.push(piece)
		);

		expect(first).toMatchObject({
			ok: true,
			value: {
				text: "I'll look up your COMP2041 assignment due date.",
				toolCalls: [
					{ id: 'call_recorded_2', name: 'lookup_course', arguments: '{"name":"COMP2041"}' }
				]
			}
		});
		expect(pieces).toEqual(["I'll look up your COMP2041 assignment due date."]);
		if (!first.ok) throw new Error('expected the call');

		const second = await converse(
			{ ...base, messages: answering(first.value as Parameters<typeof answering>[0]) },
			(piece) => pieces.push(piece)
		);

		expect(sent(1)).toMatchObject({
			stream: true,
			messages: [
				...loopStep2Request.messages.slice(0, 2),
				{
					role: 'assistant',
					content: "I'll look up your COMP2041 assignment due date.",
					tool_calls: [{ id: 'call_recorded_2', type: 'function' }]
				},
				{ role: 'tool', tool_call_id: 'call_recorded_2', content: course }
			]
		});
		expect(second).toMatchObject({
			ok: true,
			value: {
				text: 'Your COMP2041 Assignment 2 is due on 2026-07-14.',
				usage: { inputTokens: 721, outputTokens: 144 }
			}
		});
		expect(pieces.slice(1)).toEqual(['Your COMP2041 Assignment 2 is due on ', '2026-07-14.']);
	});
});
