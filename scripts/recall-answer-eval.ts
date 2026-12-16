// Recall R2's answer evaluation (features/agents/recall/docs/plan.md, "R2", gate 7 and decision 11),
// by hand, on a real key. Never run in CI: it costs money and depends on a provider.
//
//   bun scripts/recall-answer-eval.ts [--model <id>|default] [--extraction <id>] [--limit <n>]
//                                     [--only <id,id>] [--out <file>] [--dump <dir>]
//                                     [--fixture] [--no-replay] [--max-question-usd <usd>]
//                                     [--max-usd <usd>]
//
// Builds a home holding the recall evaluation set (tests/fixtures/recall/), remembered by
// `--extraction` (default `meta/muse-ember`, decision 11), and asks each of its 52 questions as the
// owner's chat message through the real turn (`consumeTurn`): the recall tools, the 12-call and
// 13-step caps, web search offered, on the `plan` route (`--model default`, the default, is the
// app's own default route over the key's list, as an owner who chose nothing gets). Each answer is
// scored by `tests/fixtures/recall/answer-scorer.ts`; each question's model calls, cost, searches,
// and rows read (replayed in workerd) are recorded. The gate: ≥ 42 of 52 correct, each in ≤ 13
// model calls and under 3 cents.
//
// The extractor's answers are kept by prompt in `tests/fixtures/recall/extraction-<model>.json`, so
// the home is remembered by one model run, once (about 2 cents), and every later run and question
// rebuilds it without a call. `--fixture` instead asks acceptance question 1 once on R1's 1,000-item
// fixture home. Stops when a question costs over `--max-question-usd` (default 0.05) or the run over
// `--max-usd` (default 1.0).
//
// Bun reads the key from `.env` (OPENROUTER_API_KEY). It is never printed or written.

import './../tests/fixtures/recall/bun-stubs';

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const { questions } = await import('../tests/fixtures/recall/evaluation-set');
const { keyConnections, keyedThinking, UnlistedModelError, evaluationAgent } =
	await import('../tests/fixtures/recall/run');
const { runAnswerEval, tallyCalls } = await import('../tests/fixtures/recall/answer-run');
const { ask, fixtureHome } = await import('../tests/fixtures/recall/answer-home');
const { createReplay } = await import('../tests/fixtures/recall/replay');
type ConverseCall = import('../tests/fixtures/recall/run').ConverseCall;

function option(name: string): string | undefined {
	const at = process.argv.indexOf(`--${name}`);
	return at >= 0 ? process.argv[at + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(`--${name}`);

const model = option('model') ?? 'default';
const extractionModel = option('extraction') ?? 'meta/muse-ember';
const limit = option('limit') ? Number(option('limit')) : undefined;
const only = option('only')?.split(',');
const out = option('out');
const dumpDir = option('dump');
const maxQuestionUsd = Number(option('max-question-usd') ?? 0.05);
const maxRunUsd = Number(option('max-usd') ?? 1);
if (dumpDir) mkdirSync(dumpDir, { recursive: true });
const cacheFile = `tests/fixtures/recall/extraction-${extractionModel.replace(/[^a-z0-9.-]+/gi, '-')}.json`;

// `--rescore <results.json> --dump <dir>`: scores a finished run's answers again (after a scorer
// change), from its dump, with no model call; writes the results file back.
const rescoreFile = option('rescore');
if (rescoreFile) {
	if (!dumpDir || !existsSync(cacheFile)) {
		console.error('--rescore needs the run’s --dump directory and its kept extraction.');
		process.exit(2);
	}
	const { evaluationHome, cachedExtraction } = await import('../tests/fixtures/recall/answer-home');
	const { scoreAnswer } = await import('../tests/fixtures/recall/answer-scorer');
	const { sources } = await import('../tests/fixtures/recall/evaluation-set');
	const bySource = new Map(sources.map((source) => [source.id, source]));
	const home = await evaluationHome(
		cachedExtraction(JSON.parse(readFileSync(cacheFile, 'utf8')), null)
	);
	const saved = JSON.parse(readFileSync(rescoreFile, 'utf8')) as {
		results: { id: string; correct: boolean }[];
		correct: number;
		gate: { correct: boolean };
	};
	// `--rows`: rows read, replayed. Each question's recall calls run again on the built home (they
	// read only, so one home serves all) and their statements are replayed in workerd.
	const replay = flag('rows') ? await createReplay() : null;
	if (replay) await replay.build('evaluation', home.storage.log);
	const results = [];
	let rowsError: string | null = null;
	for (const result of saved.results) {
		const dump = JSON.parse(readFileSync(`${dumpDir}/${result.id}.json`, 'utf8')) as {
			reply: string;
			calls: {
				call: import('$lib/modules/agents/server').RecallCall;
				answer: import('$lib/modules/agents/server').ToolAnswer;
			}[];
		};
		const scored = scoreAnswer({
			question: questions.find((question) => question.id === result.id)!,
			reply: dump.reply,
			answers: dump.calls.map((call) => call.answer),
			sourceOf: home.sourceOf,
			sources: bySource
		});
		if (scored.correct !== result.correct) {
			console.info(
				`${result.id}: ${result.correct ? 'ok' : 'FAIL'} → ${scored.correct ? 'ok' : 'FAIL'}`
			);
		}
		const rows: number[] = [];
		if (replay && !rowsError) {
			try {
				for (const { call } of dump.calls) {
					// The dump wrote a window's dates as strings.
					const revived =
						'window' in call && call.window
							? {
									...call,
									window: { from: new Date(call.window.from), to: new Date(call.window.to) }
								}
							: call;
					const from = home.storage.log.length;
					home.store.recallAnswer(revived as typeof call);
					const statements = home.storage.log
						.slice(from)
						.flatMap((entry) => (entry.t === 'sql' ? [{ q: entry.q, b: entry.b }] : []));
					const read = await replay.measure('evaluation', statements);
					rows.push(read.reduce((sum, count) => sum + count, 0));
				}
			} catch (cause) {
				rowsError = cause instanceof Error ? cause.message : String(cause);
			}
		}
		results.push({
			...result,
			...scored,
			...(replay && !rowsError
				? {
						rowsRead: rows.reduce((sum, count) => sum + count, 0),
						rowsReadMaxCall: Math.max(0, ...rows)
					}
				: {})
		});
	}
	await replay?.dispose();
	const correct = results.filter((result) => result.correct).length;
	console.info(`rescored: ${correct} of ${results.length} (was ${saved.correct})`);
	const rowsRead =
		replay && !rowsError ? rowsSummary(results.map((r) => r.rowsRead ?? null)) : null;
	if (rowsError) console.error(`rows read not replayed: ${rowsError}`);
	if (rowsRead) console.info(`rows read per question: ${JSON.stringify(rowsRead)}`);
	writeFileSync(
		rescoreFile,
		`${JSON.stringify(
			{
				...saved,
				correct,
				gate: { ...saved.gate, correct: correct >= 42 },
				...(rowsRead ? { rowsRead, replayError: null } : {}),
				results
			},
			null,
			'\t'
		)}\n`
	);
	process.exit(0);
}

const apiKey = process.env.OPENROUTER_API_KEY;
if (!apiKey) {
	console.error('Set OPENROUTER_API_KEY (Bun reads .env) to run the answer evaluation.');
	process.exit(2);
}

const calls: ConverseCall[] = [];
const connections = keyConnections(apiKey, undefined, (call) => calls.push(call));
// A kept extraction is replayed, never extended: it needs no model on the key's list (a model can
// leave the list, or stop being one an owner can pick, after its answers were kept), and a prompt it
// does not hold fails rather than being answered by another model. The fixture question reads R1's
// home and extracts nothing.
const extractionKept = existsSync(cacheFile) || flag('fixture');
const routes = [
	...(extractionKept ? [] : [{ task: 'extract', models: [extractionModel] }]),
	...(model === 'default' ? [] : [{ task: 'plan', models: [model] }])
];
let thinking;
try {
	({ thinking } = await keyedThinking({ apiKey, connections, routes, budgetUsd: 5 }));
} catch (cause) {
	if (!(cause instanceof UnlistedModelError)) throw cause;
	console.error(`${cause.message} (on this key's model list)`);
	process.exit(2);
}
const view = await thinking.viewSettings({
	organizationId: evaluationAgent.organizationId,
	agent: { id: evaluationAgent.agentId, name: evaluationAgent.name }
});
const planRoute = view.routes.find((route) => route.task === 'plan');
console.info(
	`plan route: ${planRoute?.models.join(' → ')}${planRoute?.overridden ? ' (chosen)' : ' (the default)'}`
);
const think = (input: Parameters<typeof thinking.think>[0]) => thinking.think(input);

const replay = flag('no-replay') ? null : await createReplay();

try {
	if (flag('fixture')) {
		// Acceptance question 1 on R1's 1,000-item fixture, through the same turn.
		const question = questions.find((each) => each.id === 'q-acceptance-1')!;
		const home = await fixtureHome();
		const asked = await ask(home, question.question, think);
		const tally = tallyCalls(calls.filter((call) => call.task === 'plan'));
		let rowsRead: number | null = null;
		let replayError: string | null = null;
		const perCall: number[] = [];
		if (replay) {
			// After the answer, so a replay that fails costs no answer.
			try {
				await replay.build('fixture', home.storage.log.slice(0, asked.built));
				for (const call of asked.calls) {
					const read = await replay.measure('fixture', call.statements);
					perCall.push(read.reduce((sum, rows) => sum + rows, 0));
				}
				rowsRead = perCall.reduce((sum, rows) => sum + rows, 0);
			} catch (cause) {
				replayError = cause instanceof Error ? cause.message : String(cause);
			}
		}
		const result = {
			question: question.question,
			reply: asked.reply,
			outcome: asked.outcome,
			modelCalls: tally.modelCalls,
			models: tally.models,
			recall: asked.recall,
			rowsReadPerCall: perCall,
			rowsRead,
			replayError,
			// What the model answered at each step: its words, its calls, and whether it was cut.
			steps: calls
				.filter((call) => call.task === 'plan')
				.map((call) => {
					if (!call.answer.ok) return { model: call.model, error: call.answer.error.code };
					const value = call.answer.value as {
						text?: string;
						truncated?: boolean;
						toolCalls?: { name: string; arguments: string }[];
						usage?: unknown;
					};
					return {
						model: call.model,
						text: value.text ?? '',
						truncated: value.truncated ?? false,
						toolCalls: value.toolCalls ?? [],
						usage: value.usage
					};
				}),
			costUsd: tally.costUsd,
			searches: tally.searches,
			promptTokens: tally.promptTokens
		};
		console.info(JSON.stringify(result, null, 2));
		if (out) writeFileSync(out, `${JSON.stringify(result, null, '\t')}\n`);
	} else {
		const cache = existsSync(cacheFile)
			? (JSON.parse(readFileSync(cacheFile, 'utf8')) as {
					model: string | null;
					answers: Record<string, { text: string; microUsd: number }>;
				})
			: { model: null, answers: {} };
		const asked = questions
			.filter((question) => !only || only.includes(question.id))
			.slice(0, limit);
		const run = await runAnswerEval({
			think,
			calls,
			cache,
			extractLive: !extractionKept,
			questions: asked,
			replay,
			maxQuestionUsd,
			maxRunUsd,
			onQuestion: (result, index) => {
				const mark = result.correct ? 'ok  ' : 'FAIL';
				const why = [
					...result.missingFacts.map((fact) => `missing ${fact}`),
					...result.uncited.map((ref) => `uncited ${ref}`),
					...result.broken
				].join('; ');
				console.info(
					`${String(index + 1).padStart(2)} ${mark} ${result.id}: ${result.modelCalls} calls, ` +
						`${result.recallCalls} look-ups (${result.tools.join(' ')}), ${result.rowsRead ?? '-'} rows, ` +
						`$${result.costUsd.toFixed(4)}, ${result.searches} searches${why ? ` — ${why}` : ''}`
				);
			},
			onAsked: dumpDir
				? (id, detail) =>
						writeFileSync(`${dumpDir}/${id}.json`, `${JSON.stringify(detail, null, '\t')}\n`)
				: undefined
			// The extraction is paid for once: kept even when a question fails the run.
		}).finally(() => writeFileSync(cacheFile, `${JSON.stringify(cache, null, '\t')}\n`));

		const costs = run.results.map((result) => result.costUsd);
		const modelCalls = run.results.map((result) => result.modelCalls);
		const total = costs.reduce((sum, cost) => sum + cost, 0);
		const summary = {
			model: planRoute?.models[0] ?? model,
			route: planRoute?.models ?? [],
			defaultRoute: planRoute?.default ?? [],
			extraction: { model: cache.model ?? extractionModel, ...run.extraction },
			questions: run.results.length,
			correct: run.correct,
			stopped: run.stopped,
			replayError: run.replayError,
			rowsRead: rowsSummary(run.results.map((result) => result.rowsRead)),
			gate: {
				correct: run.correct >= 42,
				calls: modelCalls.every((count) => count <= 13),
				cost: costs.every((cost) => cost < 0.03)
			},
			modelCalls: { max: Math.max(...modelCalls), mean: mean(modelCalls) },
			costUsd: { total, max: Math.max(...costs), mean: mean(costs) },
			searches: run.results.reduce((sum, result) => sum + result.searches, 0),
			unpricedCalls: run.results.reduce((sum, result) => sum + result.unpricedCalls, 0)
		};
		console.info(JSON.stringify(summary, null, 2));
		if (out) {
			writeFileSync(out, `${JSON.stringify({ ...summary, results: run.results }, null, '\t')}\n`);
			console.info(`Wrote ${out}`);
		}
	}
} finally {
	await replay?.dispose();
}

function rowsSummary(rows: readonly (number | null)[]) {
	const known = rows.filter((count): count is number => count !== null);
	return known.length === 0 ? null : { max: Math.max(...known), mean: mean(known) };
}

function mean(values: readonly number[]): number {
	return values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
}
