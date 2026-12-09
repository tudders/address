import { describe, expect, it } from 'vitest';

import { costOf, estimateInputTokens, fits, worstCaseCost, type ModelProfile } from './model';
import { formatUsd, usdToMicro } from './money';

// Haiku-shaped prices, in micro-USD per million tokens: $0.10 in, $0.50 out, $0.01 cached read,
// $0.125 cache write, and five times that above 100k prompt tokens.
const haiku: ModelProfile = {
	id: 'anthropic/claude-haiku-5.5',
	name: 'Claude Haiku 5.5',
	host: 'openrouter',
	maker: 'anthropic',
	contextWindow: 1_000_000,
	maxOutputTokens: 128_000,
	capabilities: ['tools'],
	pricing: {
		input: 100_000,
		output: 500_000,
		cachedInput: 10_000,
		cacheWrite: 125_000,
		longContext: {
			aboveInputTokens: 100_000,
			input: 500_000,
			output: 2_500_000,
			cachedInput: 50_000,
			cacheWrite: 625_000
		}
	}
};

describe('cost', () => {
	it('prices each kind of token at its own rate', () => {
		// 10,000 prompt tokens of which 4,000 cached and 1,000 written; 2,000 out.
		// 5,000 × 0.1 + 4,000 × 0.01 + 1,000 × 0.125 + 2,000 × 0.5 = 500 + 40 + 125 + 1,000 µ$
		expect(
			costOf(haiku.pricing, {
				inputTokens: 10_000,
				outputTokens: 2_000,
				cachedInputTokens: 4_000,
				cacheWriteTokens: 1_000
			})
		).toBe(1_665);
	});

	it('rounds up, so a priced call is never free', () => {
		expect(
			costOf(haiku.pricing, {
				inputTokens: 1,
				outputTokens: 0,
				cachedInputTokens: 0,
				cacheWriteTokens: 0
			})
		).toBe(1);
	});

	it('charges the long-context rate for every token once the prompt is long', () => {
		const usage = {
			inputTokens: 100_001,
			outputTokens: 0,
			cachedInputTokens: 0,
			cacheWriteTokens: 0
		};
		expect(costOf(haiku.pricing, usage)).toBe(Math.ceil((100_001 * 500_000) / 1_000_000));
	});

	it('reserves the worst case: every prompt token uncached and the answer at its cap', () => {
		expect(worstCaseCost(haiku.pricing, 3_000, 1_024)).toBe(300 + 512);
	});
});

describe('estimates', () => {
	it('over-counts prompt tokens rather than under-counting them', () => {
		const text = 'word '.repeat(400); // 2,000 characters: about 500 real tokens
		expect(estimateInputTokens([{ role: 'user', content: text }])).toBeGreaterThan(500);
	});

	it('knows when a prompt and its answer cannot fit the context window', () => {
		expect(fits({ ...haiku, contextWindow: 2_000 }, 1_500, 1_024)).toBe(false);
		expect(fits({ ...haiku, contextWindow: 2_000 }, 900, 1_024)).toBe(true);
	});
});

describe('money', () => {
	it('shows sub-cent amounts without rounding them to nothing', () => {
		expect(formatUsd(0)).toBe('$0.00');
		expect(formatUsd(420)).toBe('$0.0004');
		expect(formatUsd(19)).toBe('$0.000019');
		expect(formatUsd(1_250_000)).toBe('$1.25');
		expect(usdToMicro(0.000_001_2)).toBe(1);
	});
});
