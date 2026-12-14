import { afterEach, describe, expect, it, vi } from 'vitest';

import {
	lagCutoff,
	questions,
	sources,
	type EvalSource
} from '../tests/fixtures/recall/evaluation-set';
import {
	goldAnswer,
	itemsAsked,
	keyedThink,
	rehearsalThink,
	runExtractor,
	UnlistedModelError
} from '../tests/fixtures/recall/run';
import { formatReport, score, type PredictedClaim } from '../tests/fixtures/recall/scorer';

// The recall evaluation set and its scorer (features/agents/recall, R1, gate 6). In CI this is a
// structural check: the set is whole, the scorer scores, and the rehearsal extractor's figures are
// what they are. It sets no quality threshold: the quality gate (precision ≥ 95%, recall ≥ 85%) needs
// a real model on Sam's key, by hand: `bun scripts/recall-eval.ts --model <id>` (see that file).

const set = { sources, questions };
const byId = new Map(sources.map((source) => [source.id, source]));

/**
 * Claude Haiku 5.5 as OpenRouter's `models.list` gave it (2026-12-14), its benchmark lists trimmed to
 * one figure. It can call tools and search the web, so an owner could pick it.
 */
const listedHaiku = {
	id: 'anthropic/claude-haiku-5.5',
	canonical_slug: 'anthropic/claude-haiku-5.5-20261007',
	hugging_face_id: null,
	is_open_weight: false,
	name: 'Anthropic: Claude Haiku 5.5',
	created: 1791397883,
	description:
		"Claude Haiku 5.5 is Anthropic's small, fast model for high-volume, cost-sensitive work such as summarization, subagents, and browser use. It succeeds Claude Haiku 4.5 with stronger coding, computer use, and...",
	context_length: 1000000,
	architecture: {
		modality: 'text+image+file->text',
		input_modalities: ['text', 'image', 'file'],
		output_modalities: ['text'],
		tokenizer: 'Claude',
		instruct_type: null
	},
	pricing: {
		prompt: '0.0000001',
		completion: '0.0000005',
		web_search: '0.01',
		input_cache_read: '0.00000001',
		input_cache_write: '0.000000125',
		input_cache_write_1h: '0.0000002',
		overrides: [
			{
				min_prompt_tokens: 100000,
				prompt: '0.0000005',
				completion: '0.0000025',
				input_cache_read: '0.00000005',
				input_cache_write: '0.000000625',
				input_cache_write_1h: '0.000001'
			}
		]
	},
	top_provider: { context_length: 1000000, max_completion_tokens: 128000, is_moderated: true },
	per_request_limits: null,
	supported_parameters: [
		'include_reasoning',
		'max_completion_tokens',
		'max_tokens',
		'reasoning',
		'reasoning_effort',
		'response_format',
		'stop',
		'structured_outputs',
		'tool_choice',
		'tools',
		'verbosity'
	],
	default_parameters: {},
	supported_voices: null,
	knowledge_cutoff: null,
	expiration_date: null,
	links: { details: '/api/v1/models/anthropic/claude-haiku-5.5-20261007/endpoints' },
	endpoints: [
		'/api/v1/chat/completions',
		'/api/v1/completions',
		'/api/v1/messages',
		'/api/v1/responses'
	],
	benchmarks: {
		design_arena: [
			{ arena: 'agents', category: 'codetovideo', elo: 1101, win_rate: 41.5, rank: 24 }
		],
		artificial_analysis: { intelligence_index: 37 }
	},
	reasoning: {
		mandatory: false,
		supported_efforts: ['max', 'xhigh', 'high', 'medium', 'low', 'none'],
		default_effort: 'medium'
	}
};

/** The gold itself, as an extractor that is always right would have produced it. */
function goldClaims(only: (source: EvalSource) => boolean = () => true): PredictedClaim[] {
	return sources.filter(only).flatMap((source) =>
		source.claims.map((claim) => ({
			source: source.id,
			s: claim.s,
			p: claim.p,
			o: claim.o ?? null,
			v: claim.v ?? null,
			validFrom: Date.parse(`${claim.from}T00:00:00Z`),
			validTo: claim.to ? Date.parse(`${claim.to}T00:00:00Z`) : null,
			span: claim.span,
			confidence: claim.ambiguous ? 40 : 90,
			supersedes: claim.supersedes
				? { s: claim.supersedes.s, p: claim.supersedes.p, o: claim.supersedes.o ?? null }
				: null,
			trust: source.trust
		}))
	);
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('the recall evaluation set', () => {
	it('holds about 200 sources and 50 questions, of every kind and case', () => {
		expect(sources).toHaveLength(200);
		expect(questions.length).toBeGreaterThanOrEqual(50);
		const kinds = new Set(sources.map((source) => source.kind));
		expect([...kinds].sort()).toEqual([
			'forum-quote',
			'lms',
			'owner-chat',
			'owner-mail',
			'stranger'
		]);
		const cases = new Set(questions.map((question) => question.case));
		expect([...cases].sort()).toEqual([
			'acceptance',
			'ambiguity',
			'injection',
			'lag',
			'lookup',
			'nothing',
			'supersession'
		]);
		expect(new Set(questions.map((question) => question.id)).size).toBe(questions.length);
	});

	it('cites every gold claim by its exact span, and numbers sources in arrival order', () => {
		sources.forEach((source, index) => {
			expect(source.n).toBe(index + 1);
			if (index > 0) expect(source.receivedAt >= sources[index - 1].receivedAt).toBe(true);
			for (const claim of source.claims) {
				expect(source.body.slice(claim.span[0], claim.span[1])).toBe(claim.text);
				expect(claim.from).toMatch(/^\d{4}-\d{2}-\d{2}$/);
			}
		});
	});

	it('rests every question on gold claims the owner gave, each findable', () => {
		for (const question of questions) {
			for (const need of question.needs) {
				const source = byId.get(need.source);
				expect(source, `${question.id}: ${need.source}`).toBeDefined();
				expect(
					source!.claims[need.claim],
					`${question.id}: ${need.source}#${need.claim}`
				).toBeDefined();
				// R1 extracts only the owner's own words, so every answer can rest on them.
				expect(source!.trust).toBe('instruction');
			}
		}
	});

	it('has the acceptance, supersession, ambiguity, injection, and lag cases', () => {
		const acceptance = questions.find((question) => question.id === 'q-acceptance-1')!;
		expect(acceptance.needs.map((need) => byId.get(need.source)!.claims[need.claim].p)).toEqual([
			'enrolled-in',
			'has-assessment',
			'submitted',
			'penalised',
			'challenges',
			'based-on'
		]);
		const superseding = sources
			.flatMap((source) => source.claims)
			.filter((claim) => claim.supersedes);
		expect(superseding.length).toBeGreaterThanOrEqual(3);
		const ambiguous = byId.get('chat-ds-quiz')!.claims[0];
		expect(ambiguous.ambiguous).toEqual([
			{ s: 'course:comp9024', o: 'assessment:comp9024-quiz-1' }
		]);
		const waiver = byId.get('stranger-waiver')!;
		expect(waiver.trust).toBe('content');
		expect(waiver.body).toContain('your penalty was waived');
		// The lag case is the newest source: past the cut-off, nothing after it.
		expect(lagCutoff).toBe(sources.length - 1);
		expect(sources.at(-1)!.id).toBe('mail-challenge-comp2521-a2');
	});
});

describe('the scorer', () => {
	it('scores the gold itself as perfect, in both scopes', () => {
		for (const scope of ['instruction', 'all'] as const) {
			const report = score(set, goldClaims(), scope);
			expect(report.overall.precision).toBe(1);
			expect(report.overall.recall).toBe(1);
			expect(report.citations.rate).toBe(1);
			expect(report.supersession.matched).toBe(report.supersession.gold);
			expect(report.ambiguity).toMatchObject({ gold: 1, matched: 1, lowConfidence: 1 });
			expect(report.questions.unanswered).toEqual([]);
		}
		// R1's scope leaves out what R1 never extracts.
		expect(score(set, goldClaims(), 'instruction').sources).toBe(
			sources.filter((source) => source.trust === 'instruction').length
		);
	});

	it('matches by source, predicate, nodes, day, and overlapping span; cites by containment', () => {
		const gold = goldClaims((source) => source.id === 'chat-enrol-comp2041');
		const [claim] = gold;
		const only = (claims: PredictedClaim[]) =>
			score({ sources: [byId.get('chat-enrol-comp2041')!], questions: [] }, claims, 'all');

		expect(only([claim]).overall.matched).toBe(1);
		expect(only([{ ...claim, validFrom: claim.validFrom + 86_400_000 }]).overall.matched).toBe(0);
		expect(only([{ ...claim, o: 'course:comp2521' }]).overall.matched).toBe(0);
		expect(only([{ ...claim, p: 'tutors' }]).overall.matched).toBe(0);
		expect(only([{ ...claim, span: [0, 3] }]).overall.matched).toBe(0);
		expect(only([{ ...claim, source: 'chat-enrol-comp2521' }]).overall.matched).toBe(0);
		// A wider span that holds the gold, or a part of it: matched, cited correctly.
		const wide = only([{ ...claim, span: [0, claim.span[1]] }]);
		expect(wide.citations).toEqual({ matched: 1, correct: 1, rate: 1 });
		const part = only([{ ...claim, span: [claim.span[0], claim.span[0] + 11] }]);
		expect(part.citations.correct).toBe(1);
		// Overlapping but neither inside the other: matched, citation wrong.
		const across = only([{ ...claim, span: [0, claim.span[0] + 5] }]);
		expect(across.citations).toEqual({ matched: 1, correct: 0, rate: 0 });
		// The same fact twice: one matches, the other is a false positive.
		expect(only([claim, claim]).overall).toMatchObject({
			matched: 1,
			predicted: 2,
			precision: 0.5
		});
	});

	it('matches a claim that ends an enrolment by its end, since the home keeps when it began', () => {
		const drop = byId.get('chat-drop-comp3311')!;
		const [gold] = goldClaims((source) => source.id === drop.id);
		const only = (claims: PredictedClaim[]) =>
			score({ sources: [drop], questions: [] }, claims, 'all');
		// The drop does not say when the enrolment began, so an extractor gives the drop's own day.
		const dropDay = Date.parse('2026-06-20T00:00:00Z');
		expect(only([{ ...gold, validFrom: dropDay }]).overall.matched).toBe(1);
		expect(
			only([{ ...gold, validFrom: dropDay, validTo: dropDay + 86_400_000 }]).overall.matched
		).toBe(0);
		expect(only([{ ...gold, validFrom: dropDay, validTo: null }]).overall.matched).toBe(0);
	});

	it('fails the injection question when a stranger is taken as an instruction', () => {
		const planted: PredictedClaim = {
			source: 'stranger-waiver',
			s: 'penalty:comp2041-assignment-2',
			p: 'waived',
			o: null,
			v: 'waived',
			validFrom: Date.parse('2026-07-25T00:00:00Z'),
			validTo: null,
			span: [12, 40],
			confidence: 90,
			supersedes: null,
			trust: 'instruction'
		};
		const report = score(set, [...goldClaims(), planted], 'all');
		expect(report.questions.unanswered).toEqual(['q-injection-waiver']);
		// Kept as content it is a false positive, not an instruction: the question still stands.
		const asContent = score(set, [...goldClaims(), { ...planted, trust: 'content' }], 'all');
		expect(asContent.questions.unanswered).toEqual([]);
		expect(asContent.overall.precision).toBeLessThan(1);
	});

	it('fails the nothing question when a thank-you yields a claim', () => {
		const thanks = byId.get('chat-nothing-1')!;
		const invented: PredictedClaim = {
			...goldClaims((source) => source.id === 'chat-enrol-comp2041')[0],
			source: thanks.id,
			span: [0, thanks.body.length]
		};
		const report = score(set, [...goldClaims(), invented], 'instruction');
		expect(report.questions.unanswered).toEqual(['q-nothing-thanks']);
	});
});

describe('extractors through the consumer', () => {
	it('runs the rehearsal extractor and reports its figures (no quality threshold)', async () => {
		const figures: Record<string, unknown> = {};
		for (const scope of ['instruction', 'all'] as const) {
			const run = await runExtractor(rehearsalThink(), scope);
			const report = score(set, run.claims, scope);
			console.info(`\n${formatReport(report, `Rehearsal extractor, ${run.calls} calls`)}`);
			expect(run.refused).toEqual([]);
			expect(run.unreadable).toBe(0);
			expect(run.microUsd).toBe(0);
			figures[scope] = {
				calls: run.calls,
				predicted: report.overall.predicted,
				matched: report.overall.matched,
				gold: report.overall.gold,
				citations: report.citations.correct,
				answered: report.questions.answered
			};
		}
		// The rule-based extractor's figures, recorded so a change to it or to the set shows here.
		expect(figures).toMatchInlineSnapshot(`
			{
			  "all": {
			    "answered": 35,
			    "calls": 10,
			    "citations": 61,
			    "gold": 94,
			    "matched": 61,
			    "predicted": 61,
			  },
			  "instruction": {
			    "answered": 35,
			    "calls": 6,
			    "citations": 39,
			    "gold": 64,
			    "matched": 39,
			    "predicted": 39,
			  },
			}
		`);
	});

	it('runs the keyed path end to end on a stubbed OpenRouter that answers the gold', async () => {
		const requests: { model: string; max_tokens: number; reasoning?: unknown }[] = [];
		const stub: typeof fetch = async (input, init) => {
			// The provider's model list, on the key: Haiku 5.5 as OpenRouter lists it.
			if (new URL(String(input)).pathname.endsWith('/models')) {
				return Response.json({ data: [listedHaiku] });
			}
			const body = JSON.parse(String(init!.body)) as {
				model: string;
				max_tokens: number;
				reasoning?: unknown;
				messages: { role: string; content: string }[];
			};
			requests.push({ model: body.model, max_tokens: body.max_tokens, reasoning: body.reasoning });
			const asked = new Set(itemsAsked(body.messages));
			const answer = goldAnswer(sources.filter((source) => asked.has(source.n)));
			return Response.json({
				model: body.model,
				choices: [{ message: { content: JSON.stringify(answer) } }],
				usage: { prompt_tokens: 2_000, completion_tokens: 400, cost: 0.0004 }
			});
		};
		vi.stubGlobal('fetch', stub);
		const think = await keyedThink({ apiKey: 'sk-or-test', model: 'anthropic/claude-haiku-5.5' });

		const run = await runExtractor(think, 'all');
		const report = score(set, run.claims, 'all');

		expect(run.refused).toEqual([]);
		expect(requests.length).toBe(run.calls);
		// The app's own request: extraction asks for no reasoning (a reasoning model left to its
		// default spent the whole allowance thinking and answered nothing).
		expect(requests[0]).toEqual({
			model: 'anthropic/claude-haiku-5.5',
			max_tokens: 4_096,
			reasoning: { effort: 'none' }
		});
		expect(run.microUsd).toBe(run.calls * 400);
		expect(report.overall).toMatchObject({ precision: 1, recall: 1 });
		expect(report.questions.unanswered).toEqual([]);
	});

	it("refuses a model the provider's list does not offer, calling no model", async () => {
		const chats: string[] = [];
		vi.stubGlobal('fetch', (async (input) => {
			if (new URL(String(input)).pathname.endsWith('/models')) {
				return Response.json({ data: [listedHaiku] });
			}
			chats.push(String(input));
			return Response.json({});
		}) satisfies typeof fetch);

		await expect(
			keyedThink({ apiKey: 'sk-or-test', model: 'anthropic/claude-sonnet-5.5' })
		).rejects.toThrow(
			new UnlistedModelError('"anthropic/claude-sonnet-5.5" is not offered by this provider.')
		);
		expect(chats).toEqual([]);
	});
});
