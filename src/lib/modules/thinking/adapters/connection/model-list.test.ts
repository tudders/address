import { describe, expect, it } from 'vitest';

import { capabilitiesOf, isFree, isSelectable, tierOf } from '../../domain/model';
import { modelsFromListing } from './model-list';

// `models.list` output as the integrations contract shapes it (models stage 1, seam 1): entries
// trimmed from the provider's real list of 2026-12-14, with prices in USD per million tokens.

const haiku = {
	id: 'anthropic/claude-haiku-5.5',
	version: 'anthropic/claude-haiku-5.5-20261007',
	name: 'Claude Haiku 5.5',
	maker: 'anthropic',
	description: "Claude Haiku 5.5 is Anthropic's small, fast model for high-volume work.",
	released: '2026-10-07',
	openWeights: false,
	limits: { contextWindow: 1_000_000, maxOutputTokens: 128_000 },
	modalities: { input: ['text', 'image', 'file'], output: ['text'] },
	tools: { supported: true, forced: true },
	search: { supported: true },
	reasoning: {
		supported: true,
		mandatory: false,
		efforts: ['max', 'xhigh', 'high', 'medium', 'low', 'none'],
		defaultEffort: 'medium',
		returnsText: true
	},
	structure: { schema: true, json: true },
	sampling: ['stop'],
	prices: {
		input: 0.1,
		output: 0.5,
		cachedInput: 0.01,
		cacheWrite: 0.125,
		cacheWrite1h: 0.2,
		perSearchUsd: 0.01,
		longContext: {
			aboveInputTokens: 100_000,
			input: 0.5,
			output: 2.5,
			cachedInput: 0.05,
			cacheWrite: 0.625
		}
	},
	moderated: true,
	evidence: [
		{ source: 'artificial_analysis', name: 'intelligence_index', value: 37, general: true },
		{ source: 'design_arena', name: 'elo', value: 1304, rank: 44, category: 'website' }
	],
	source: { id: 'anthropic/claude-haiku-5.5', pricing: { prompt: '0.0000001' } }
};

const geminiFlash = {
	id: 'google/gemini-3.8-flash',
	version: 'google/gemini-3.8-flash-20260902',
	name: 'Gemini 3.8 Flash',
	maker: 'google',
	limits: { contextWindow: 1_048_576, maxOutputTokens: 65_536 },
	modalities: { input: ['text', 'image', 'video', 'file', 'audio'], output: ['text'] },
	tools: { supported: true, forced: true },
	search: { supported: true },
	reasoning: {
		supported: true,
		mandatory: true,
		efforts: ['high', 'medium', 'low'],
		defaultEffort: 'medium'
	},
	structure: { schema: true, json: true },
	sampling: ['seed', 'stop', 'temperature', 'top_p'],
	prices: {
		input: 0.825,
		output: 4.125,
		cachedInput: 0.0825,
		cacheWrite: 0.0416666666666667,
		reasoning: 4.125,
		imageIn: 0.825,
		audioIn: 0.825,
		perSearchUsd: 0.014
	},
	moderated: false,
	evidence: [
		{ source: 'artificial_analysis', name: 'intelligence_index', value: 31, general: true }
	],
	source: {}
};

// No native search: listed (it converses) but an owner cannot pick it.
const deepseekFlash = {
	id: 'deepseek/deepseek-v4.1-flash',
	name: 'DeepSeek V4.1 Flash',
	maker: 'deepseek',
	limits: { contextWindow: 1_048_576, maxOutputTokens: 943_718 },
	modalities: { input: ['text', 'image'], output: ['text'] },
	tools: { supported: true, forced: true, parallel: true },
	search: { supported: false },
	reasoning: { supported: true, mandatory: false, efforts: ['max', 'high', 'low', 'none'] },
	structure: { schema: true, json: true },
	sampling: ['temperature'],
	prices: { input: 0.05, output: 0.48, cachedInput: 0.018 },
	evidence: [],
	source: {}
};

const free = {
	id: 'meta/muse-ember-1.1:free',
	name: 'Muse Ember 1.1 (free)',
	maker: 'meta',
	limits: { contextWindow: 1_048_576, maxOutputTokens: 524_288 },
	modalities: { input: ['text'], output: ['text'] },
	tools: { supported: true },
	search: { supported: false },
	reasoning: { supported: true, mandatory: true },
	structure: { schema: true, json: true },
	sampling: [],
	prices: { input: 0, output: 0 },
	evidence: [],
	source: {}
};

describe("reading a provider's model list", () => {
	it('keeps everything the provider says, in the app’s terms and prices', () => {
		const [model] = modelsFromListing({ models: [haiku] }, 'provider-a')!;
		expect(model).toEqual({
			id: 'anthropic/claude-haiku-5.5',
			version: 'anthropic/claude-haiku-5.5-20261007',
			name: 'Claude Haiku 5.5',
			provider: 'provider-a',
			maker: 'anthropic',
			description: haiku.description,
			released: '2026-10-07',
			openWeights: false,
			contextWindow: 1_000_000,
			maxOutputTokens: 128_000,
			modalities: haiku.modalities,
			tools: { supported: true, forced: true },
			search: { supported: true },
			reasoning: haiku.reasoning,
			structure: { schema: true, json: true },
			sampling: ['stop'],
			// Micro-USD per million tokens.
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
			},
			// A search is micro-USD each.
			otherPrices: { cacheWrite1h: 200_000, perSearch: 10_000 },
			moderated: true,
			evidence: haiku.evidence,
			source: haiku.source
		});
		expect(capabilitiesOf(model)).toEqual([
			'tools',
			'search',
			'vision',
			'reasoning',
			'structured-output'
		]);
		expect(tierOf(model)).toBe('economy');
	});

	it('keeps a model that must reason, with the efforts it accepts', () => {
		const [model] = modelsFromListing({ models: [geminiFlash] }, 'provider-a')!;
		expect(model.reasoning).toEqual({
			supported: true,
			mandatory: true,
			efforts: ['high', 'medium', 'low'],
			defaultEffort: 'medium'
		});
		expect(model.otherPrices).toEqual({
			reasoning: 4_125_000,
			imageIn: 825_000,
			audioIn: 825_000,
			perSearch: 14_000
		});
		expect(model.pricing.cacheWrite).toBe(41_667);
	});

	it('prices cached reads and cache writes at the input price when the provider gives none', () => {
		const [model] = modelsFromListing({ models: [deepseekFlash] }, 'provider-a')!;
		expect(model.pricing).toEqual({
			input: 50_000,
			output: 480_000,
			cachedInput: 18_000,
			cacheWrite: 50_000
		});
		expect(isSelectable(model)).toBe(false);
	});

	it('takes the context window as the largest answer when the provider gives none', () => {
		const [model] = modelsFromListing(
			{ models: [{ ...haiku, limits: { contextWindow: 200_000 } }] },
			'provider-a'
		)!;
		expect(model.maxOutputTokens).toBe(200_000);
	});

	it('knows a free model', () => {
		const [model] = modelsFromListing({ models: [free] }, 'provider-a')!;
		expect(isFree(model)).toBe(true);
	});

	it('drops an entry it cannot read, and keeps the rest', () => {
		const broken = [
			{ ...haiku, id: '' },
			{ ...haiku, id: 'lab/no-prices', prices: { input: 'cheap' } },
			{ ...haiku, id: 'lab/no-window', limits: {} },
			{ ...haiku, id: 'lab/no-modalities', modalities: null },
			'not a model',
			null
		];
		const models = modelsFromListing({ models: [...broken, geminiFlash] }, 'provider-a')!;
		expect(models.map((model) => model.id)).toEqual([geminiFlash.id]);
	});

	it('reads what it can of an entry and leaves out fields of the wrong kind', () => {
		const odd = {
			...geminiFlash,
			description: 42,
			retires: '2027-01-31',
			tools: 'yes',
			reasoning: { supported: true, efforts: ['high', 'ultra', 7], defaultEffort: 'ultra' },
			sampling: ['seed', 3],
			evidence: [{ source: 'x', name: 'y', value: 'high' }, ...geminiFlash.evidence]
		};
		const [model] = modelsFromListing({ models: [odd] }, 'provider-a')!;
		expect(model).not.toHaveProperty('description');
		expect(model.retires).toBe('2027-01-31');
		expect(model.tools).toEqual({ supported: false });
		expect(model.reasoning).toEqual({ supported: true, efforts: ['high'] });
		expect(model.sampling).toEqual(['seed']);
		expect(model.evidence).toEqual(geminiFlash.evidence);
	});

	it('keeps the first of two entries with the same id', () => {
		const models = modelsFromListing(
			{ models: [haiku, { ...haiku, name: 'Second' }] },
			'provider-a'
		)!;
		expect(models.map((model) => model.name)).toEqual(['Claude Haiku 5.5']);
	});

	it('says the list could not be read when it is not a list at all', () => {
		expect(modelsFromListing(null, 'provider-a')).toBeNull();
		expect(modelsFromListing({ data: [] }, 'provider-a')).toBeNull();
		expect(modelsFromListing({ models: 'all of them' }, 'provider-a')).toBeNull();
		expect(modelsFromListing({ models: [] }, 'provider-a')).toEqual([]);
	});
});
