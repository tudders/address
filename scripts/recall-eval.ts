// Scores an extractor on the recall evaluation set (tests/fixtures/recall/), by hand.
//
// The quality gate of recall R1 (features/agents/recall/docs/plan.md, "Gates", 6: claim precision
// ≥ 95% and recall ≥ 85%) needs a real model, so it is never run in CI. Run it for every extractor
// or prompt change, and record the figures in plan.md's "Measurements" table.
//
//   bun scripts/recall-eval.ts
//       The rehearsal extractor (free, no key): the same figures CI asserts.
//
//   OPENROUTER_API_KEY=sk-or-... bun scripts/recall-eval.ts --model anthropic/claude-haiku-5.5
//       A real model, through the consumer's own prompt and validation and the thinking module's
//       real gateway, ledger, and budget (in memory). 10 calls for the whole set (`--scope all`,
//       the default for a real model, so the extractor is scored on every kind of source), or 6
//       for what R1 extracts (`--scope instruction`). Spends real money: about 200 items at the
//       plan's ≤ 25 µUSD each, well under the default `--budget 5` (USD a day).
//
//   --out <file.json>   also writes the reports and the run's cost, for the record.
//
// The key is read from the environment and never printed or written.

import { mkdirSync, writeFileSync } from 'node:fs';

import { questions, sources } from '../tests/fixtures/recall/evaluation-set';
import {
	keyedThink,
	listedModel,
	rehearsalThink,
	runExtractor
} from '../tests/fixtures/recall/run';
import { formatReport, score, type Scope } from '../tests/fixtures/recall/scorer';

function option(name: string): string | undefined {
	const at = process.argv.indexOf(`--${name}`);
	return at >= 0 ? process.argv[at + 1] : undefined;
}

const model = option('model');
const scopes: Scope[] = option('scope')
	? [option('scope') as Scope]
	: model
		? ['all']
		: ['instruction', 'all'];
const out = option('out');
/** `--dump <dir>` writes each batch's raw answer there, to see why one was unreadable. */
const dumpDir = option('dump');
if (dumpDir) mkdirSync(dumpDir, { recursive: true });

let think;
if (model) {
	const apiKey = process.env.OPENROUTER_API_KEY;
	if (!apiKey) {
		console.error('Set OPENROUTER_API_KEY to score a real model.');
		process.exit(2);
	}
	// A model outside the catalogue is priced from OpenRouter's public list, for this run only.
	const listed = await listedModel(model);
	if (!listed) {
		console.error(`OpenRouter does not list ${model}.`);
		process.exit(2);
	}
	think = await keyedThink({
		apiKey,
		model,
		budgetUsd: Number(option('budget') ?? 5),
		extraModels: [listed]
	});
} else {
	think = rehearsalThink();
}

const results = [];
for (const scope of scopes) {
	const run = await runExtractor(
		think,
		scope,
		dumpDir
			? (from, to, text) => writeFileSync(`${dumpDir}/${scope}-${from}-${to}.txt`, text)
			: undefined
	);
	const report = score({ sources, questions }, run.claims, scope);
	const title = `${model ?? 'rehearsal extractor'}: ${run.calls} calls, ${run.items} items`;
	console.info(formatReport(report, title));
	console.info(
		`  cost: ${run.microUsd} µUSD (${(run.microUsd / run.items).toFixed(1)} per item); ` +
			`dropped by validation ${run.dropped}; unreadable answers ${run.unreadable}; ` +
			`refused ${run.refused.length > 0 ? run.refused.join(', ') : 'none'}\n`
	);
	results.push({
		scope,
		model: model ?? 'rehearsal',
		models: run.models,
		run: { ...run, claims: undefined },
		report
	});
}

if (out) {
	writeFileSync(out, `${JSON.stringify(results, null, '\t')}\n`);
	console.info(`Wrote ${out}`);
}
