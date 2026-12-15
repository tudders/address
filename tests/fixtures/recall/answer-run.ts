import {
	ask,
	cachedExtraction,
	evaluationHome,
	type ExtractionCache,
	type Think
} from './answer-home';
import { scoreAnswer, type AnswerScore } from './answer-scorer';
import { questions as allQuestions, sources, type EvalQuestion } from './evaluation-set';
import type { Replay } from './replay';
import type { ConverseCall } from './run';

// The answer eval's run (recall R2, gate 7): every question through a fresh evaluation home, each
// scored (`answer-scorer.ts`) and measured. Model calls, cost, and searches come from what the
// provider answered each `chat.converse` (`ConverseCall`, recorded by `keyConnections`), so they are
// the provider's own figures; rows read come from the workerd replay when one is given.

export interface QuestionResult extends AnswerScore {
	readonly question: string;
	readonly reply: string;
	readonly outcome: string;
	/** Model calls the turn made (`plan` calls that reached the provider, failed ones included). */
	readonly modelCalls: number;
	readonly models: readonly string[];
	readonly recallCalls: number;
	readonly tools: readonly string[];
	/** Rows read by the recall calls, as workerd counts them; null without a replay. */
	readonly rowsRead: number | null;
	readonly costUsd: number;
	/** Calls whose cost the provider did not report (priced as 0 here). */
	readonly unpricedCalls: number;
	readonly searches: number;
	readonly promptTokens: number;
	readonly tainted: boolean;
}

export interface AnswerRun {
	readonly results: readonly QuestionResult[];
	readonly correct: number;
	/** Stopped before the end: why. */
	readonly stopped: string | null;
	/** Why rows read could not be replayed (they are null then). */
	readonly replayError: string | null;
	readonly extraction: { readonly calls: number; readonly costUsd: number };
}

interface Usage {
	readonly inputTokens?: number;
	readonly costUsd?: number;
	readonly searches?: number;
}

/** What one question's model calls came to. */
export function tallyCalls(calls: readonly ConverseCall[]) {
	let costUsd = 0;
	let unpriced = 0;
	let searches = 0;
	let promptTokens = 0;
	const models = new Set<string>();
	for (const call of calls) {
		models.add(call.model);
		if (!call.answer.ok) continue;
		const usage = (call.answer.value as { usage?: Usage }).usage ?? {};
		if (typeof usage.costUsd === 'number') costUsd += usage.costUsd;
		else unpriced++;
		searches += usage.searches ?? 0;
		promptTokens += usage.inputTokens ?? 0;
	}
	return {
		modelCalls: calls.length,
		costUsd,
		unpriced,
		searches,
		promptTokens,
		models: [...models]
	};
}

export async function runAnswerEval(options: {
	/** Thinking's `think` for the turn (`plan`) and, uncached, extraction. */
	readonly think: Think;
	/** The provider's answers so far: the run reads the ones each question added. */
	readonly calls: readonly ConverseCall[];
	readonly cache: { model: string | null; answers: ExtractionCache['answers'] };
	/** Whether extraction may call the model for a prompt the cache does not hold. */
	readonly extractLive: boolean;
	readonly questions?: readonly EvalQuestion[];
	readonly replay?: Replay | null;
	/** Stop when one question costs more than this (USD). */
	readonly maxQuestionUsd?: number;
	/** Stop when the run (extraction included) has cost more than this (USD). */
	readonly maxRunUsd?: number;
	readonly onQuestion?: (result: QuestionResult, index: number) => void;
	/** Each question's tool answers and reply, for a dump. */
	readonly onAsked?: (id: string, asked: unknown) => void;
}): Promise<AnswerRun> {
	const questions = options.questions ?? allQuestions;
	const bySource = new Map(sources.map((source) => [source.id, source]));
	const extract = cachedExtraction(options.cache, options.extractLive ? options.think : null);
	const first = await evaluationHome(extract);
	const extraction = {
		calls: extract.calls,
		costUsd: extract.microUsd / 1_000_000
	};
	const replay = options.replay ?? null;
	/** Each question's recall statements, replayed at the end so a replay failure loses no answer. */
	let firstBuilt = 0;
	const statements: (readonly { q: string; b: (string | number | null)[] }[])[] = [];

	const results: QuestionResult[] = [];
	let spent = extraction.costUsd;
	let stopped: string | null = null;
	for (const [index, question] of questions.entries()) {
		// A fresh home per question, built the same way from the kept extraction: no model call.
		const home = index === 0 ? first : await evaluationHome(cachedExtraction(options.cache, null));
		const from = options.calls.length;
		const asked = await ask(home, question.question, options.think);
		const tally = tallyCalls(options.calls.slice(from).filter((call) => call.task === 'plan'));
		const rowsRead: number | null = null;
		if (index === 0) firstBuilt = asked.built;
		statements.push(asked.calls.flatMap((call) => call.statements));
		const score = scoreAnswer({
			question,
			reply: asked.reply,
			answers: asked.calls.map((call) => call.answer),
			sourceOf: home.sourceOf,
			sources: bySource
		});
		const result: QuestionResult = {
			...score,
			question: question.question,
			reply: asked.reply,
			outcome: asked.outcome,
			modelCalls: tally.modelCalls,
			models: tally.models,
			recallCalls: asked.recall?.calls.length ?? 0,
			tools: asked.recall?.calls.map((call) => call.tool) ?? [],
			rowsRead,
			costUsd: tally.costUsd,
			unpricedCalls: tally.unpriced,
			searches: tally.searches,
			promptTokens: tally.promptTokens,
			tainted: asked.tainted
		};
		results.push(result);
		options.onQuestion?.(result, index);
		options.onAsked?.(question.id, {
			reply: asked.reply,
			recall: asked.recall,
			calls: asked.calls.map((call) => ({ call: call.call, answer: call.answer })),
			// What the model itself asked for at each step, invalid calls included.
			steps: options.calls
				.slice(from)
				.filter((call) => call.task === 'plan')
				.map((call) =>
					call.answer.ok
						? {
								model: call.model,
								text: (call.answer.value as { text?: string }).text ?? '',
								toolCalls: (call.answer.value as { toolCalls?: unknown[] }).toolCalls ?? []
							}
						: { model: call.model, error: call.answer.error.code }
				)
		});
		spent += tally.costUsd;
		if (options.maxQuestionUsd !== undefined && tally.costUsd > options.maxQuestionUsd) {
			stopped = `${question.id} cost $${tally.costUsd.toFixed(4)}, over $${options.maxQuestionUsd}`;
			break;
		}
		if (options.maxRunUsd !== undefined && spent > options.maxRunUsd) {
			stopped = `the run has cost $${spent.toFixed(4)}, over $${options.maxRunUsd}`;
			break;
		}
	}
	let measured = results;
	let replayError: string | null = null;
	if (replay && results.length > 0) {
		try {
			await replay.build('evaluation', first.storage.log.slice(0, firstBuilt));
			const rows: number[] = [];
			for (const each of statements) {
				const read = await replay.measure('evaluation', each);
				rows.push(read.reduce((sum, count) => sum + count, 0));
			}
			measured = results.map((result, index) => ({ ...result, rowsRead: rows[index] }));
		} catch (cause) {
			replayError = cause instanceof Error ? cause.message : String(cause);
		}
	}
	return {
		results: measured,
		replayError,
		correct: measured.filter((result) => result.correct).length,
		stopped,
		extraction
	};
}
