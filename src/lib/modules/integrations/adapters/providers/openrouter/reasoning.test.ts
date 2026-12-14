import { afterEach, describe, expect, it, vi } from 'vitest';

import { createValidator } from '$lib/shared/validation';
import { chatConverse } from './operations';
import { createProvider } from './provider';

// How much a reasoning model thinks, and what an answer cut off at the token limit looks like
// (recall R1's evaluation, 2026-12-14). Left to its default, Haiku 5.5 spent a whole 4,096-token
// extraction allowance reasoning and returned no text with `finish_reason: "length"`, which was
// passed on as an empty answer. Muse Ember's reasoning is mandatory: it refuses `none` with a 400.

afterEach(() => {
	vi.unstubAllGlobals();
});

const model = 'anthropic/claude-haiku-5.5';
const context = {
	organizationId: 'org-1',
	connectionId: 'conn-1',
	credentials: { apiKey: 'sk-or-tenant' }
};
const messages = [{ role: 'user', content: 'Extract the facts.' }];
const usage = { prompt_tokens: 2_481, completion_tokens: 4_096, cost: 0.002_3 };

function answers(...responses: (() => Response)[]) {
	const fetched = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => {
		const next = responses.shift();
		if (!next) throw new Error('No more responses.');
		return next();
	});
	vi.stubGlobal('fetch', fetched);
	return fetched;
}

const sent = (fetched: ReturnType<typeof answers>, call = 0) =>
	JSON.parse(String(fetched.mock.calls[call][1].body)) as Record<string, unknown>;

const answered =
	(content: string, finish = 'stop') =>
	() =>
		Response.json({ model, choices: [{ message: { content }, finish_reason: finish }], usage });

const mandatory = () =>
	Response.json(
		{
			error: {
				code: 400,
				message: 'Reasoning is mandatory for this endpoint and cannot be disabled.'
			}
		},
		{ status: 400 }
	);

const converse = (input: Record<string, unknown>, onPartial?: (delta: string) => void) =>
	createProvider().operations['chat.converse'](
		{ ...context, onPartial },
		{
			model,
			messages,
			maxTokens: 4_096,
			...input
		}
	);

describe('chat.converse, reasoning', () => {
	it('asks for the effort it is given, and for none of its own when given none', async () => {
		const fetched = answers(answered('{"items":[]}'), answered('{"items":[]}'));

		await converse({ reasoning: 'none' });
		await converse({});

		expect(sent(fetched, 0).reasoning).toEqual({ effort: 'none' });
		expect(sent(fetched, 1)).not.toHaveProperty('reasoning');
	});

	it('asks once more with minimal when the model refuses to stop reasoning', async () => {
		const fetched = answers(mandatory, answered('{"items":[]}'));

		const result = await converse({ reasoning: 'none' });

		expect(result).toMatchObject({ ok: true, value: { text: '{"items":[]}' } });
		expect(fetched).toHaveBeenCalledTimes(2);
		expect(sent(fetched, 1).reasoning).toEqual({ effort: 'minimal' });
	});

	it('does not ask again for any other refusal, or for an effort other than none', async () => {
		const other = () =>
			Response.json({ error: { code: 400, message: 'Bad model.' } }, { status: 400 });
		const fetched = answers(other, mandatory);

		expect(await converse({ reasoning: 'none' })).toMatchObject({
			ok: false,
			error: { code: 'invalid-request' }
		});
		expect(await converse({ reasoning: 'low' })).toMatchObject({
			ok: false,
			error: { code: 'invalid-request' }
		});
		expect(fetched).toHaveBeenCalledTimes(2);
	});

	it('takes only the efforts OpenRouter knows', () => {
		const input = createValidator(chatConverse.input);
		expect(input.parse({ model, messages, reasoning: 'minimal' }).ok).toBe(true);
		expect(input.parse({ model, messages, reasoning: 'maximum' }).ok).toBe(false);
	});
});

describe('chat.converse, an answer cut off at the token limit', () => {
	const output = createValidator(chatConverse.output);

	it('says so, and the output is still valid', async () => {
		answers(answered('', 'length'), answered('{"items":[{"n":1', 'length'), answered('{}'));

		for (const text of ['', '{"items":[{"n":1']) {
			const result = await converse({});
			expect(result).toMatchObject({ ok: true, value: { text, truncated: true } });
			if (result.ok) expect(output.parse(result.value).ok).toBe(true);
		}
		const whole = await converse({});
		expect(whole.ok && whole.value).not.toHaveProperty('truncated');
	});

	it('says so when the answer was streamed', async () => {
		const chunk = (content: string, finish: string | null) =>
			`data: ${JSON.stringify({ model, choices: [{ delta: { content }, finish_reason: finish }] })}\n\n`;
		const body = [chunk('{"say":"Hel', null), chunk('', 'length'), 'data: [DONE]\n\n'].join('');
		answers(() => new Response(body, { headers: { 'content-type': 'text/event-stream' } }));
		const deltas: string[] = [];

		const result = await converse({}, (delta) => deltas.push(delta));

		expect(deltas).toEqual(['{"say":"Hel']);
		expect(result).toMatchObject({ ok: true, value: { text: '{"say":"Hel', truncated: true } });
	});
});
