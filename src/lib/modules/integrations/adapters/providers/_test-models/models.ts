import type { ListedModel } from '../../../domain/ai-generate';

// The fixed lists of the E2E model providers. Real-shaped: each entry is an OpenRouter model of
// 2026-12-14 as OpenRouter's `models.list` maps it, trimmed (no description, one benchmark), with two
// deliberate changes so the E2E run can prove thinking's rules:
//
// - Nano Banana 3 makes images only here (OpenRouter's also writes text), so it is a model the list
//   returns and thinking must leave out.
// - Muse Ember 1.1 (free) can search here, at no charge (OpenRouter's cannot), so a free model is
//   selectable and the E2E can show its "free" badge and prove it is never a default.
//
// `source` says it came from here, not from a provider.

type Entry = Omit<ListedModel, 'source' | 'evidence' | 'sampling'> & {
	readonly general?: number;
	readonly sampling?: string[];
};

function list(provider: string, entries: Entry[]): readonly ListedModel[] {
	return entries.map((entry) => listed(provider, entry));
}

function listed(provider: string, entry: Entry): ListedModel {
	const { general, sampling, ...model } = entry;
	return {
		...model,
		sampling: sampling ?? ['stop'],
		evidence:
			general === undefined
				? []
				: [
						{
							source: 'Artificial Analysis',
							name: 'Intelligence index',
							value: general,
							general: true
						}
					],
		source: { provider, id: model.id, fixture: 'E2E test provider list (models stage 1)' }
	};
}

const textOut = (...input: string[]) => ({ input, output: ['text'] });
const tools = { supported: true, forced: true, parallel: false, strict: false };
const search = { supported: true, options: false };
const structured = { schema: true, json: true };

/** `test-models-a`: Anthropic, Google, and Meta. Sonnet is the one name containing "son". */
export const testModelsA = list('test-models-a', [
	{
		id: 'anthropic/claude-sonnet-5.5',
		version: 'anthropic/claude-sonnet-5.5-20260928',
		name: 'Claude Sonnet 5.5',
		maker: 'anthropic',
		released: '2026-09-28',
		openWeights: false,
		limits: { contextWindow: 1_000_000, maxOutputTokens: 128_000 },
		modalities: textOut('text', 'image', 'file'),
		tools,
		search,
		reasoning: {
			supported: true,
			mandatory: true,
			efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
			defaultEffort: 'high',
			returnsText: true
		},
		structure: structured,
		prices: {
			input: 2,
			output: 10,
			cachedInput: 0.1,
			cacheWrite: 2.5,
			cacheWrite1h: 4,
			perSearchUsd: 0.01
		},
		moderated: true,
		general: 55
	},
	{
		id: 'anthropic/claude-haiku-5.5',
		version: 'anthropic/claude-haiku-5.5-20261007',
		name: 'Claude Haiku 5.5',
		maker: 'anthropic',
		released: '2026-10-07',
		openWeights: false,
		limits: { contextWindow: 1_000_000, maxOutputTokens: 128_000 },
		modalities: textOut('text', 'image', 'file'),
		tools,
		search,
		reasoning: {
			supported: true,
			mandatory: false,
			efforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
			defaultEffort: 'medium',
			returnsText: true
		},
		structure: structured,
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
		general: 37
	},
	{
		id: 'google/gemini-3.8-flash',
		version: 'google/gemini-3.8-flash-20260902',
		name: 'Gemini 3.8 Flash',
		maker: 'google',
		released: '2026-09-02',
		openWeights: false,
		limits: { contextWindow: 1_048_576, maxOutputTokens: 65_536 },
		modalities: textOut('text', 'image', 'video', 'file', 'audio'),
		tools,
		search,
		reasoning: {
			supported: true,
			mandatory: true,
			efforts: ['low', 'medium', 'high'],
			defaultEffort: 'medium',
			returnsText: true
		},
		structure: structured,
		sampling: ['temperature', 'top_p', 'seed', 'stop'],
		prices: {
			input: 0.825,
			output: 4.125,
			cachedInput: 0.0825,
			cacheWrite: 0.0416666666667,
			reasoning: 4.125,
			audioIn: 0.825,
			imageIn: 0.825,
			perSearchUsd: 0.014
		},
		moderated: false,
		general: 31
	},
	{
		// Tools and search, but no structured output: never in `plan`'s route.
		id: 'anthropic/claude-opus-4.1',
		version: 'anthropic/claude-4.1-opus-20250805',
		name: 'Claude Opus 4.1',
		maker: 'anthropic',
		released: '2025-08-05',
		knowledgeCutoff: '2025-01-31',
		openWeights: false,
		limits: { contextWindow: 200_000, maxOutputTokens: 32_000 },
		modalities: textOut('image', 'text', 'file'),
		tools,
		search,
		reasoning: { supported: true, mandatory: false, returnsText: true },
		structure: { schema: false, json: false },
		sampling: ['temperature', 'top_p', 'top_k', 'stop'],
		prices: {
			input: 15,
			output: 75,
			cachedInput: 1.5,
			cacheWrite: 18.75,
			cacheWrite1h: 30,
			perSearchUsd: 0.01
		},
		moderated: true
	},
	{
		// Makes images only: the list returns it, thinking must not offer it.
		id: 'google/gemini-nano-banana-3',
		version: 'google/gemini-nano-banana-3-20261208',
		name: 'Nano Banana 3',
		maker: 'google',
		released: '2026-12-08',
		openWeights: false,
		limits: { contextWindow: 131_072, maxOutputTokens: 65_536 },
		modalities: { input: ['image', 'text'], output: ['image'] },
		tools,
		search,
		reasoning: {
			supported: true,
			mandatory: false,
			efforts: ['none', 'minimal', 'high'],
			defaultEffort: 'minimal',
			returnsText: true
		},
		structure: { schema: false, json: false },
		sampling: ['temperature', 'top_p', 'seed'],
		prices: { input: 1.5, output: 7.5, imageOut: 30, perSearchUsd: 0.014 },
		moderated: false
	},
	{
		// Free: every price zero. Selectable, never a default.
		id: 'meta/muse-ember-1.1:free',
		version: 'meta/muse-ember-1.1-20261208',
		name: 'Muse Ember 1.1 (free)',
		maker: 'meta',
		released: '2026-12-08',
		openWeights: false,
		limits: { contextWindow: 1_048_576, maxOutputTokens: 524_288 },
		modalities: textOut('text', 'image', 'video', 'file', 'audio'),
		tools,
		search,
		reasoning: {
			supported: true,
			mandatory: true,
			efforts: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
			defaultEffort: 'max',
			returnsText: true
		},
		structure: structured,
		sampling: ['temperature', 'top_p', 'top_k', 'seed', 'repetition_penalty'],
		prices: { input: 0, output: 0, perSearchUsd: 0 },
		moderated: false
	}
]);

/** `test-models-b`: OpenAI, xAI, and Meta; none of A's models. */
export const testModelsB = list('test-models-b', [
	{
		id: 'openai/gpt-5.4-mini',
		version: 'openai/gpt-5.4-mini-20260317',
		name: 'GPT-5.4 Mini',
		maker: 'openai',
		released: '2026-03-17',
		knowledgeCutoff: '2025-08-31',
		openWeights: false,
		limits: { contextWindow: 400_000, maxOutputTokens: 128_000 },
		modalities: textOut('file', 'image', 'text'),
		tools,
		search,
		reasoning: {
			supported: true,
			mandatory: false,
			efforts: ['none', 'low', 'medium', 'high', 'xhigh'],
			defaultEffort: 'medium',
			returnsText: true
		},
		structure: structured,
		sampling: ['seed'],
		prices: { input: 0.75, output: 4.5, cachedInput: 0.075, perSearchUsd: 0.01 },
		moderated: true
	},
	{
		id: 'openai/gpt-6.2-sol',
		version: 'openai/gpt-6.2-sol-20261117',
		name: 'GPT-6.2 Sol',
		maker: 'openai',
		released: '2026-11-17',
		openWeights: false,
		limits: { contextWindow: 1_050_000, maxOutputTokens: 128_000 },
		modalities: textOut('file', 'image', 'text'),
		tools,
		search,
		reasoning: {
			supported: true,
			mandatory: true,
			efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
			defaultEffort: 'medium',
			returnsText: true
		},
		structure: structured,
		sampling: ['seed'],
		prices: { input: 2, output: 10, cachedInput: 0.1, cacheWrite: 2.5, perSearchUsd: 0.01 },
		moderated: true,
		general: 57
	},
	{
		id: 'x-ai/grok-4.7',
		version: 'x-ai/grok-4.7-20260916',
		name: 'Grok 4.7',
		maker: 'x-ai',
		released: '2026-09-16',
		openWeights: false,
		limits: { contextWindow: 500_000, maxOutputTokens: 450_000 },
		modalities: textOut('text', 'image', 'file'),
		tools,
		search,
		reasoning: {
			supported: true,
			mandatory: true,
			efforts: ['low', 'medium', 'high', 'xhigh'],
			defaultEffort: 'high',
			returnsText: true
		},
		structure: structured,
		sampling: ['temperature', 'top_p', 'top_k', 'seed', 'stop', 'logprobs'],
		prices: { input: 2, output: 6, cachedInput: 0.5, perSearchUsd: 0.005 },
		moderated: false,
		general: 35
	},
	{
		id: 'meta/muse-ember',
		version: 'meta/muse-ember-20261109',
		name: 'Muse Ember',
		maker: 'meta',
		released: '2026-11-09',
		openWeights: false,
		limits: { contextWindow: 1_048_576, maxOutputTokens: 943_718 },
		modalities: textOut('text', 'image', 'video', 'file', 'audio'),
		tools,
		search,
		reasoning: {
			supported: true,
			mandatory: true,
			efforts: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
			defaultEffort: 'max',
			returnsText: true
		},
		structure: structured,
		sampling: ['temperature', 'top_p', 'top_k', 'seed', 'repetition_penalty'],
		prices: {
			input: 0.1,
			output: 0.5,
			cachedInput: 0.004,
			cacheWrite: 0.125,
			perSearchUsd: 0.0025
		},
		moderated: true,
		general: 36
	}
]);
