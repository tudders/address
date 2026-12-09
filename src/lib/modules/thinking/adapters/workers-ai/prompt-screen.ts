import type { Screening } from '../../domain/prompt';
import type { PromptScreen } from '../../ports/prompt-screen';

// A prompt-injection screen on a Workers AI text classifier, through the `AI` binding.
//
// Which model: Cloudflare names Llama Prompt Guard 2 (`@cf/meta/prompt-guard-2-86m`) as its
// guardrail model, but on 2026-12-09 it was not in this account's Workers AI catalogue
// (`wrangler ai models`), and Llama Guard 3 is a content-safety classifier, not an injection one. So
// this adapter is wired only when `PROMPT_SCREEN_MODEL` names a classifier, and it reads the
// documented text-classification output (`[{ label, score }]`), treating a label that names an
// injection or jailbreak as the injection score and a benign label as its complement. Check the
// model's schema before setting the variable.
//
// A classifier reads a few hundred tokens, so long text is read in chunks, and the text is suspect
// when any chunk is. Text longer than the chunks read is `unknown` unless a chunk was already
// suspect. Any failure is `unknown`: the screen never throws.

/** The one method of the `AI` binding this uses. */
export interface TextClassifier {
	run(model: string, input: { text: string }, options?: unknown): Promise<unknown>;
}

export interface WorkersAiScreenOptions {
	readonly model: string;
	/** The injection score at or above which text is suspect. */
	readonly threshold?: number;
	readonly chunkChars?: number;
	readonly maxChunks?: number;
}

const injectionLabel = /injection|jailbreak|malicious|unsafe|attack|label_1/i;
const benignLabel = /benign|safe|label_0/i;

/** The injection score in a classifier's answer, or null when the answer has no usable label. */
export function injectionScore(output: unknown): number | null {
	const rows = (Array.isArray(output) ? output : [output]).filter(
		(row): row is { label: string; score: number } =>
			typeof row === 'object' &&
			row !== null &&
			typeof (row as { label?: unknown }).label === 'string' &&
			typeof (row as { score?: unknown }).score === 'number'
	);
	const bad = rows.filter((row) => injectionLabel.test(row.label) && !/^benign$/i.test(row.label));
	if (bad.length > 0) return Math.max(...bad.map((row) => row.score));
	const good = rows.find((row) => benignLabel.test(row.label));
	return good ? 1 - good.score : null;
}

function chunksOf(text: string, size: number): string[] {
	const chunks: string[] = [];
	for (let start = 0; start < text.length; start += size)
		chunks.push(text.slice(start, start + size));
	return chunks.length > 0 ? chunks : [''];
}

export function createWorkersAiScreen(
	ai: TextClassifier,
	options: WorkersAiScreenOptions
): PromptScreen {
	const threshold = options.threshold ?? 0.8;
	const size = options.chunkChars ?? 1_500;
	const max = options.maxChunks ?? 8;
	const unknown: Screening = { verdict: 'unknown', model: options.model };

	return {
		async screen(text): Promise<Screening> {
			const chunks = chunksOf(text, size);
			const read = chunks.slice(0, max);
			try {
				const scores = await Promise.all(
					read.map(async (chunk) => injectionScore(await ai.run(options.model, { text: chunk })))
				);
				if (scores.some((score) => score === null)) return unknown;
				const score = Math.max(...(scores as number[]));
				if (score >= threshold) return { verdict: 'suspect', score, model: options.model };
				if (read.length < chunks.length) return { ...unknown, score };
				return { verdict: 'clean', score, model: options.model };
			} catch {
				return unknown;
			}
		}
	};
}

/**
 * Screens with every screen at once: suspect when any of them is; otherwise the first screen's
 * verdict (the strongest, listed first), so a classifier's `unknown` is not hidden by a pattern
 * match's `clean`.
 */
export function layered(...screens: readonly PromptScreen[]): PromptScreen {
	return {
		async screen(text, signal): Promise<Screening> {
			const results = await Promise.all(
				screens.map((screen) =>
					screen
						.screen(text, signal)
						.catch((): Screening => ({ verdict: 'unknown', model: 'screen-failed' }))
				)
			);
			const suspect = results
				.filter((result) => result.verdict === 'suspect')
				.sort((a, b) => (b.score ?? 0) - (a.score ?? 0))[0];
			return suspect ?? results[0];
		}
	};
}
