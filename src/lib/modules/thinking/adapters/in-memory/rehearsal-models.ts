import type { ModelEvidence, ModelProfile, ModelReasoning, TokenPrices } from '../../domain/model';

// The list an agent with no key rehearses on, outside production only (E2E's `APP_ENV=test`), and
// the in-memory thinking's list when a test gives none. Six entries copied from the provider's real
// list of 2026-12-14, every one selectable (text in and out, tools, and native search), so routing,
// budgets, and the default-route rule run exactly as on a real key. It keeps the ids today's
// behaviour and E2E name: the default rule puts Claude Haiku 5.5 first for every everyday task, with
// Muse Ember (another maker) behind it, and Claude Opus 5.5 first for hard reasoning.
//
// Nothing here is a recommendation: a keyed agent's defaults come from its own provider's list.

const provider = 'rehearsal';

/** USD per million tokens, as the provider lists them, into micro-USD per million tokens. */
function usd(input: number, output: number, cachedInput: number, cacheWrite: number): TokenPrices {
	const micro = (value: number) => Math.round(value * 1_000_000);
	return {
		input: micro(input),
		output: micro(output),
		cachedInput: micro(cachedInput),
		cacheWrite: micro(cacheWrite)
	};
}

const index = (value: number): ModelEvidence[] => [
	{ source: 'artificial_analysis', name: 'intelligence_index', value, general: true }
];

const textImageFile = { input: ['text', 'image', 'file'], output: ['text'] };
const everything = { input: ['text', 'image', 'video', 'file', 'audio'], output: ['text'] };
const structured = { schema: true, json: true };
const mustReason = (
	efforts: ModelReasoning['efforts'],
	defaultEffort: ModelReasoning['defaultEffort']
): ModelReasoning => ({ supported: true, mandatory: true, efforts, defaultEffort });
const claudeEfforts = ['max', 'xhigh', 'high', 'medium', 'low'] as const;

const claude = {
	provider,
	maker: 'anthropic',
	contextWindow: 1_000_000,
	maxOutputTokens: 128_000,
	modalities: textImageFile,
	tools: { supported: true, forced: true },
	search: { supported: true },
	structure: structured,
	sampling: ['stop'],
	moderated: true
} as const;

export const rehearsalModels: readonly ModelProfile[] = [
	{
		...claude,
		id: 'anthropic/claude-haiku-5.5',
		version: 'anthropic/claude-haiku-5.5-20261007',
		name: 'Claude Haiku 5.5',
		released: '2026-10-07',
		reasoning: {
			supported: true,
			mandatory: false,
			efforts: [...claudeEfforts, 'none'],
			defaultEffort: 'medium'
		},
		pricing: {
			...usd(0.1, 0.5, 0.01, 0.125),
			// Prompts over 100k tokens are billed at five times the rate, for every token.
			longContext: { aboveInputTokens: 100_000, ...usd(0.5, 2.5, 0.05, 0.625) }
		},
		otherPrices: { cacheWrite1h: 200_000, perSearch: 10_000 },
		evidence: index(37)
	},
	{
		...claude,
		id: 'anthropic/claude-sonnet-5.5',
		version: 'anthropic/claude-sonnet-5.5-20260928',
		name: 'Claude Sonnet 5.5',
		released: '2026-09-28',
		reasoning: mustReason(claudeEfforts, 'high'),
		pricing: usd(2, 10, 0.1, 2.5),
		otherPrices: { cacheWrite1h: 4_000_000, perSearch: 10_000 },
		evidence: index(55)
	},
	{
		...claude,
		id: 'anthropic/claude-opus-5.5',
		version: 'anthropic/claude-opus-5.5-20260921',
		name: 'Claude Opus 5.5',
		released: '2026-09-22',
		reasoning: mustReason(claudeEfforts, 'high'),
		pricing: usd(4, 20, 0.2, 5),
		otherPrices: { cacheWrite1h: 8_000_000, perSearch: 10_000 },
		evidence: index(59)
	},
	{
		id: 'meta/muse-ember',
		version: 'meta/muse-ember-20261109',
		name: 'Muse Ember',
		provider,
		maker: 'meta',
		released: '2026-11-09',
		contextWindow: 1_048_576,
		maxOutputTokens: 943_718,
		modalities: everything,
		tools: { supported: true, forced: true },
		search: { supported: true },
		reasoning: mustReason(['max', 'xhigh', 'high', 'medium', 'low', 'minimal'], 'max'),
		structure: structured,
		sampling: ['repetition_penalty', 'seed', 'temperature', 'top_k', 'top_p'],
		pricing: usd(0.1, 0.5, 0.004, 0.125),
		otherPrices: { perSearch: 2_500 },
		moderated: true,
		evidence: index(36)
	},
	{
		id: 'google/gemini-3.8-flash',
		version: 'google/gemini-3.8-flash-20260902',
		name: 'Gemini 3.8 Flash',
		provider,
		maker: 'google',
		released: '2026-09-02',
		contextWindow: 1_048_576,
		maxOutputTokens: 65_536,
		modalities: everything,
		tools: { supported: true, forced: true },
		search: { supported: true },
		reasoning: mustReason(['high', 'medium', 'low'], 'medium'),
		structure: structured,
		sampling: ['seed', 'stop', 'temperature', 'top_p'],
		pricing: usd(0.825, 4.125, 0.0825, 0.041_666_7),
		otherPrices: {
			reasoning: 4_125_000,
			imageIn: 825_000,
			audioIn: 825_000,
			perSearch: 14_000
		},
		moderated: false,
		evidence: index(31)
	},
	{
		id: 'openai/gpt-6.2-sol',
		version: 'openai/gpt-6.2-sol-20261117',
		name: 'GPT-6.2 Sol',
		provider,
		maker: 'openai',
		released: '2026-11-17',
		contextWindow: 1_050_000,
		maxOutputTokens: 128_000,
		modalities: textImageFile,
		tools: { supported: true, forced: true },
		search: { supported: true },
		reasoning: mustReason(['max', 'xhigh', 'high', 'medium', 'low'], 'medium'),
		structure: structured,
		sampling: ['seed'],
		pricing: {
			...usd(2, 10, 0.1, 2.5),
			longContext: { aboveInputTokens: 272_000, ...usd(4, 15, 0.2, 5) }
		},
		otherPrices: { perSearch: 10_000 },
		moderated: true,
		evidence: index(57)
	}
];
