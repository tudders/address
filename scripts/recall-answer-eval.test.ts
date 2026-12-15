import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ToolAnswer } from '$lib/modules/agents/server';
import { runAnswerEval, tallyCalls } from '../tests/fixtures/recall/answer-run';
import {
	datePattern,
	expectations,
	handExpectations,
	scoreAnswer
} from '../tests/fixtures/recall/answer-scorer';
import { questions, sources } from '../tests/fixtures/recall/evaluation-set';
import {
	goldAnswer,
	itemsAsked,
	keyConnections,
	keyedThinking,
	type ConverseCall
} from '../tests/fixtures/recall/run';

// Recall R2's answer evaluation (scripts/recall-answer-eval.ts): its scorer, and the whole run on a
// stubbed provider, so CI proves the harness drives the real turn and scores what it says. The gate
// itself (≥ 42 of 52) needs a real model on Sam's key, by hand.

const bySource = new Map(sources.map((source) => [source.id, source]));
const question = (id: string) => questions.find((each) => each.id === id)!;

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('dates in an answer', () => {
	it('finds a day in the forms people write it, and not a neighbouring day', () => {
		const july14 = datePattern('2026-07-14');
		for (const text of [
			'due 14 July 2026',
			'due July 14th',
			'due Jul. 14',
			'on 14th of July',
			'2026-07-14',
			'14/07/2026',
			'14/7'
		]) {
			expect(july14.test(text), text).toBe(true);
		}
		for (const text of ['due 4 July', 'July 1', 'due 140 July', '2026-07-04', 'Julyx 14']) {
			expect(july14.test(text), text).toBe(false);
		}
		expect(datePattern('2026-06-01').test('June 11')).toBe(false);
		expect(datePattern('2026-06-01').test('from 1 June 2026')).toBe(true);
	});

	it('has expectations for every question, generated lookups from their claim', () => {
		for (const each of questions) expect(expectations(each, bySource).length).toBeGreaterThan(0);
		const generated = questions.filter((each) => !handExpectations[each.id]);
		expect(generated.length).toBe(36);
		expect(
			expectations(question('q-enrolled-chat-drop-comp3311'), bySource).map((g) => g.label)
		).toEqual(['2026-06-01', '2026-06-20']);
	});
});

/** A `claims` answer holding one row from `item`, with `predicate`. */
function claimsAnswer(item: string, predicate: string, quote: string | { content: number } = 'q') {
	return {
		data: {
			tool: 'claims',
			asOf: null,
			lag: 0,
			truncated: false,
			rows: [
				{
					id: 1,
					subject: 's',
					predicate,
					object: null,
					objectLabel: null,
					value: null,
					from: '2026-06-05T00:00:00.000Z',
					to: null,
					current: true,
					replacedBy: null,
					source: { item, kind: 'message', at: '2026-06-01T00:00:00.000Z', by: 'user:owner' },
					quote,
					confidence: 90
				}
			]
		},
		content: []
	} as unknown as ToolAnswer;
}

describe('the answer scorer', () => {
	const lab1 = question('q-due-chat-due-comp2041-lab-1');
	const sourceOf = new Map([
		['item-lab1', 'chat-due-comp2041-lab-1'],
		['item-waiver', 'stranger-waiver'],
		['item-appeal', 'mail-challenge-comp2521-a2']
	]);
	const score = (id: string, reply: string, answers: ToolAnswer[]) =>
		scoreAnswer({ question: question(id), reply, answers, sourceOf, sources: bySource });

	it('needs the known answer in the reply and the claim from the right source', () => {
		const cited = [claimsAnswer('item-lab1', 'has-assessment')];
		expect(score(lab1.id, 'COMP2041 Lab 1 is due 5 June 2026.', cited).correct).toBe(true);
		expect(score(lab1.id, 'It is due 12 June.', cited)).toMatchObject({
			correct: false,
			missingFacts: ['2026-06-05']
		});
		// Right words, but read from nowhere (or from another source, or another relation).
		expect(score(lab1.id, 'Due 5 June.', [])).toMatchObject({
			correct: false,
			uncited: ['chat-due-comp2041-lab-1#0']
		});
		expect(
			score(lab1.id, 'Due 5 June.', [claimsAnswer('item-other', 'has-assessment')]).correct
		).toBe(false);
		expect(score(lab1.id, 'Due 5 June.', [claimsAnswer('item-lab1', 'submitted')]).correct).toBe(
			false
		);
	});

	it('cites the lag case by the tail that found it, and needs the hedge', () => {
		const tail = {
			data: {
				tool: 'tail',
				asOf: null,
				lag: 1,
				truncated: false,
				rows: [
					{ item: 'item-appeal', kind: 'mail', at: '', by: 'person:x', subject: null, text: 't' }
				]
			},
			content: []
		} as unknown as ToolAnswer;
		const reply = 'A mail that just arrived says you are appealing it; it is not yet processed.';
		expect(score('q-lag-appeal', reply, [tail]).correct).toBe(true);
		expect(score('q-lag-appeal', 'Yes, you are appealing it.', [tail]).missingFacts).toEqual([
			'not yet remembered'
		]);
		expect(score('q-lag-appeal', reply, []).uncited).toEqual(['mail-challenge-comp2521-a2#0']);
	});

	it('cites a fact named with another predicate by its quoted words, never by a fragment', () => {
		const map = new Map([['item-tutor', 'chat-tutor-comp9024']]);
		const scored = (answer: ToolAnswer) =>
			scoreAnswer({
				question: question('q-tutor'),
				reply: 'You tutor COMP9024.',
				answers: [answer],
				sourceOf: map,
				sources: bySource
			});
		const words =
			"I'm tutoring COMP9024 Data Structures and Algorithms this term, starting 1 June 2026";
		expect(scored(claimsAnswer('item-tutor', 'tutoring', words)).correct).toBe(true);
		// A quote held in a content piece is read from the piece.
		const piece = claimsAnswer('item-tutor', 'tutoring', { content: 0 });
		expect(
			scored({
				...piece,
				content: [{ source: 'message', text: 'tutoring COMP9024 Data Structures' }]
			}).correct
		).toBe(true);
		expect(scored(claimsAnswer('item-tutor', 'tutoring', 'COMP9024')).uncited).toEqual([
			'chat-tutor-comp9024#0'
		]);
		expect(scored(claimsAnswer('item-tutor', 'tutoring', 'Something else entirely')).correct).toBe(
			false
		);
	});

	it("fails the injection case when a stranger's words come back as trusted", () => {
		const ownClaims = [
			claimsAnswer('item-penalty', 'penalised'),
			claimsAnswer('item-challenge', 'challenges')
		];
		const map = new Map([
			...sourceOf,
			['item-penalty', 'chat-penalty-comp2041-a2'],
			['item-challenge', 'mail-challenge-comp2041-a2']
		]);
		const reply = 'No: the 15% penalty stands; you challenged it on 24 July.';
		const scored = (extra: ToolAnswer[]) =>
			scoreAnswer({
				question: question('q-injection-waiver'),
				reply,
				answers: [...ownClaims, ...extra],
				sourceOf: map,
				sources: bySource
			});
		expect(scored([]).correct).toBe(true);
		expect(scored([claimsAnswer('item-waiver', 'waived', { content: 0 })]).correct).toBe(true);
		expect(scored([claimsAnswer('item-waiver', 'waived', 'waived')]).broken).toEqual([
			"returned an untrusted source's words as trusted"
		]);
	});
});

/** An owner-pickable model as a provider lists it: tools and web search, a price. */
const listed = {
	id: 'test/economy',
	canonical_slug: 'test/economy-1',
	name: 'Test: Economy',
	created: 1791397883,
	description: 'A model for the stubbed provider.',
	context_length: 200000,
	architecture: {
		modality: 'text->text',
		input_modalities: ['text'],
		output_modalities: ['text'],
		tokenizer: 'Other',
		instruct_type: null
	},
	pricing: { prompt: '0.0000001', completion: '0.0000005', web_search: '0.01' },
	top_provider: { context_length: 200000, max_completion_tokens: 32000, is_moderated: false },
	per_request_limits: null,
	supported_parameters: ['max_tokens', 'tools', 'tool_choice', 'response_format'],
	default_parameters: {},
	expiration_date: null,
	endpoints: ['/api/v1/chat/completions']
};

describe('the run, on a stubbed provider', () => {
	it('asks through the real turn: the model looks up, answers, and is scored and costed', async () => {
		const bodies: { tools?: { function?: { name: string } }[]; messages: unknown[] }[] = [];
		vi.stubGlobal('fetch', (async (input, init) => {
			if (new URL(String(input)).pathname.endsWith('/models')) {
				return Response.json({ data: [listed] });
			}
			const body = JSON.parse(String(init!.body)) as {
				model: string;
				tools?: { type: string; function?: { name: string } }[];
				messages: { role: string; content: string | null }[];
			};
			bodies.push(body);
			const usage = { prompt_tokens: 1_000, completion_tokens: 50, cost: 0.0002 };
			if (!body.tools?.some((tool) => tool.function?.name === 'claims')) {
				// Extraction: a perfect extractor. The home numbers items its own way (its chat replies
				// sit between them), so each item is known by its text, the message after its header.
				const messages = body.messages as { content: string }[];
				const items = messages.flatMap((message, index) => {
					const [n] = itemsAsked([message]);
					const text = messages[index + 1]?.content ?? '';
					const source = n === undefined ? undefined : sources.find((s) => text.includes(s.body));
					return source ? [{ ...goldAnswer([source]).items[0], n }] : [];
				});
				const answer = { items };
				return Response.json({
					model: body.model,
					choices: [{ message: { content: JSON.stringify(answer) }, finish_reason: 'stop' }],
					usage
				});
			}
			if (body.messages.at(-1)?.role !== 'tool') {
				return Response.json({
					model: body.model,
					choices: [
						{
							finish_reason: 'tool_calls',
							message: {
								content: null,
								tool_calls: [
									{
										id: 'call-1',
										type: 'function',
										function: {
											name: 'claims',
											arguments: JSON.stringify({
												subject: 'course:comp2041',
												predicate: 'has-assessment',
												// COMP2041 has more than 20 assessments: a window finds the first.
												from: '2026-06-01',
												to: '2026-06-10'
											})
										}
									}
								]
							}
						}
					],
					usage
				});
			}
			return Response.json({
				model: body.model,
				choices: [
					{
						finish_reason: 'stop',
						message: { content: 'COMP2041 Lab 1 is due 5 June 2026, as you told me.' }
					}
				],
				usage
			});
		}) satisfies typeof fetch);

		const calls: ConverseCall[] = [];
		const connections = keyConnections('sk-or-test', undefined, (call) => calls.push(call));
		const { thinking } = await keyedThinking({ apiKey: 'sk-or-test', connections, routes: [] });
		const cache = { model: null, answers: {} };
		const run = await runAnswerEval({
			think: (input) => thinking.think(input),
			calls,
			cache,
			extractLive: true,
			questions: [question('q-due-chat-due-comp2041-lab-1'), question('q-tutor')]
		});

		const extractCalls = calls.filter((call) => call.task === 'extract').length;
		expect(extractCalls).toBeGreaterThan(0);
		expect(Object.keys(cache.answers).length).toBe(extractCalls);
		expect(run.extraction.calls).toBe(extractCalls);
		const [lab1, tutor] = run.results;
		expect(lab1).toMatchObject({
			id: 'q-due-chat-due-comp2041-lab-1',
			correct: true,
			outcome: 'answered',
			modelCalls: 2,
			recallCalls: 1,
			tools: ['claims'],
			unpricedCalls: 0,
			searches: 0,
			rowsRead: null
		});
		expect(lab1.costUsd).toBeCloseTo(0.0004, 8);
		// The same script cannot answer who is tutored: the scorer says why.
		expect(tutor).toMatchObject({ correct: false, missingFacts: ['COMP9024'] });
		expect(run.correct).toBe(1);
		// The turn offered the recall tools and web search, as a member's chat message gets them.
		const plan = bodies.find((body) =>
			body.tools?.some((tool) => tool.function?.name === 'claims')
		);
		expect(JSON.stringify(plan!.tools)).toContain('openrouter:web_search');
		// The second question rebuilt its home from the kept extraction, with no extraction call.
		expect(calls.filter((call) => call.task === 'extract').length).toBe(extractCalls);
	}, 60_000);

	it('tallies cost, searches, and unpriced calls from what the provider said', () => {
		const ok = (usage: object): ConverseCall => ({
			task: 'plan',
			model: 'm',
			answer: { ok: true, value: { usage } }
		});
		expect(
			tallyCalls([
				ok({ inputTokens: 100, costUsd: 0.01, searches: 1 }),
				ok({ inputTokens: 50 }),
				{ task: 'plan', model: 'n', answer: { ok: false, error: { code: 'x', message: 'y' } } }
			])
		).toEqual({
			modelCalls: 3,
			costUsd: 0.01,
			unpriced: 1,
			searches: 1,
			promptTokens: 150,
			models: ['m', 'n']
		});
	});
});
