import { describe, expect, it } from 'vitest';

import {
	capabilitiesOf,
	costOf,
	estimateInputTokens,
	fitReasoning,
	fits,
	isFree,
	isSelectable,
	tierOf,
	worstCaseCost,
	type ModelProfile
} from './model';
import { aModel } from './model.testing';
import { formatUsd, usdToMicro } from './money';

// Haiku-shaped prices, in micro-USD per million tokens: $0.10 in, $0.50 out, $0.01 cached read,
// $0.125 cache write, and five times that above 100k prompt tokens.
const haiku: ModelProfile = aModel('anthropic/claude-haiku-5.5', {
	name: 'Claude Haiku 5.5',
	contextWindow: 1_000_000,
	maxOutputTokens: 128_000,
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
});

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

// Trimmed from the provider's list of 2026-12-14: Gemini 3.8 Flash must reason and accepts only
// high, medium, and low; Muse Ember must reason and accepts minimal to max; Haiku 5.5 can stop.
const geminiFlash = aModel('google/gemini-3.8-flash', {
	name: 'Gemini 3.8 Flash',
	modalities: { input: ['text', 'image', 'video', 'file', 'audio'], output: ['text'] },
	reasoning: {
		supported: true,
		mandatory: true,
		efforts: ['high', 'medium', 'low'],
		defaultEffort: 'medium'
	},
	pricing: { input: 825_000, output: 4_125_000, cachedInput: 82_500, cacheWrite: 41_667 },
	otherPrices: { perSearch: 14_000, reasoning: 4_125_000, imageIn: 825_000, audioIn: 825_000 }
});
const museEmber = aModel('meta/muse-ember', {
	reasoning: {
		supported: true,
		mandatory: true,
		efforts: ['max', 'xhigh', 'high', 'medium', 'low', 'minimal'],
		defaultEffort: 'max'
	}
});
const haikuReasons = aModel('anthropic/claude-haiku-5.5', {
	reasoning: {
		supported: true,
		mandatory: false,
		efforts: ['max', 'xhigh', 'high', 'medium', 'low', 'none'],
		defaultEffort: 'medium'
	}
});

describe('what a model can do', () => {
	it('reads its capabilities from what the provider says', () => {
		expect(capabilitiesOf(geminiFlash)).toEqual([
			'tools',
			'search',
			'vision',
			'reasoning',
			'structured-output'
		]);
		const plain = aModel('lab/plain', {
			tools: { supported: false },
			search: { supported: false },
			structure: { schema: false, json: true }
		});
		expect(capabilitiesOf(plain)).toEqual([]);
	});

	it('offers a model only when it takes and gives text, calls tools, and searches the web', () => {
		expect(isSelectable(geminiFlash)).toBe(true);
		expect(isSelectable(aModel('lab/no-search', { search: { supported: false } }))).toBe(false);
		expect(isSelectable(aModel('lab/no-tools', { tools: { supported: false } }))).toBe(false);
		const painter = aModel('lab/painter', {
			modalities: { input: ['text'], output: ['image'] }
		});
		expect(isSelectable(painter)).toBe(false);
	});

	it('puts a model in a tier by its input price', () => {
		expect(tierOf(haiku)).toBe('economy');
		expect(tierOf(aModel('lab/one', { pricing: { ...haiku.pricing, input: 1_000_000 } }))).toBe(
			'economy'
		);
		expect(tierOf(aModel('lab/sonnet', { pricing: { ...haiku.pricing, input: 2_000_000 } }))).toBe(
			'standard'
		);
		expect(tierOf(aModel('lab/three', { pricing: { ...haiku.pricing, input: 3_000_000 } }))).toBe(
			'standard'
		);
		expect(tierOf(aModel('lab/opus', { pricing: { ...haiku.pricing, input: 4_000_000 } }))).toBe(
			'flagship'
		);
	});

	it('is free only when every price is zero', () => {
		const zero = { input: 0, output: 0, cachedInput: 0, cacheWrite: 0 };
		expect(isFree(aModel('meta/muse-ember-1.1:free', { pricing: zero }))).toBe(true);
		expect(isFree(haiku)).toBe(false);
		// Free tokens but a paid search is not free.
		expect(
			isFree(aModel('lab/searches', { pricing: zero, otherPrices: { perSearch: 10_000 } }))
		).toBe(false);
	});
});

describe('fitting the reasoning a task asks for to the model', () => {
	it('sends nothing when the task asks for nothing, or the model does not reason', () => {
		expect(fitReasoning(undefined, geminiFlash)).toBeUndefined();
		expect(fitReasoning('none', aModel('lab/plain'))).toBeUndefined();
	});

	it('sends what was asked when the model accepts it', () => {
		expect(fitReasoning('none', haikuReasons)).toBe('none');
		expect(fitReasoning('medium', geminiFlash)).toBe('medium');
	});

	it('asks a model that must reason for the least it accepts when the task asks for none', () => {
		expect(fitReasoning('none', geminiFlash)).toBe('low');
		expect(fitReasoning('none', museEmber)).toBe('minimal');
	});

	it('asks for the most it accepts when the task asks for more than that', () => {
		expect(fitReasoning('max', geminiFlash)).toBe('high');
	});

	it('sends what was asked when the provider does not publish the efforts', () => {
		expect(fitReasoning('none', aModel('lab/quiet', { reasoning: { supported: true } }))).toBe(
			'none'
		);
	});
});
