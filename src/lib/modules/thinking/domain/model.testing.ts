import type { ModelProfile } from './model';

// For tests only: a model profile in full, selectable (text in and out, tools, search), with
// structured output and no reasoning, priced at $1 in and $5 out per million tokens unless told
// otherwise. Tests say only what matters to them.

export function aModel(id: string, overrides: Partial<ModelProfile> = {}): ModelProfile {
	return {
		id,
		name: id,
		provider: 'test-provider',
		maker: id.split('/')[0] ?? id,
		contextWindow: 200_000,
		maxOutputTokens: 8_192,
		modalities: { input: ['text'], output: ['text'] },
		tools: { supported: true },
		search: { supported: true },
		reasoning: { supported: false },
		structure: { schema: true, json: true },
		sampling: [],
		pricing: { input: 1_000_000, output: 5_000_000, cachedInput: 100_000, cacheWrite: 1_000_000 },
		otherPrices: {},
		evidence: [],
		...overrides
	};
}

/** Prices in micro-USD per million tokens, cached reads at a tenth and cache writes at input. */
export function priced(input: number, output: number): ModelProfile['pricing'] {
	return { input, output, cachedInput: input / 10, cacheWrite: input };
}

/** The provider's overall quality figure for a model. */
export function general(value: number): ModelProfile['evidence'] {
	return [{ source: 'test-index', name: 'intelligence_index', value, general: true }];
}
