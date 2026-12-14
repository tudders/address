import type { ModelId, ModelProfile, TokenPrices } from '../../domain/model';
import type { RoutingPolicy } from '../../domain/routing';
import type { ModelCatalogue } from '../../ports/model-catalogue';

// The models an owner can route to through OpenRouter, with OpenRouter's list prices. Copied from
// OpenRouter's public model list (https://openrouter.ai/api/v1/models) on the date below; OpenRouter
// quotes USD per token, kept here as micro-USD per million tokens. Every call through OpenRouter
// reports what it actually charged, and that is what the ledger records; these prices are used to
// reserve against the budget before a call, and for a call that reports no cost.
//
// To refresh: fetch the list, update the prices and `pricedOn`, and add or retire models here. A
// model an organisation routes to that is later removed from this list is skipped by routing, so
// its tasks fall through to the next model in their route.

export const pricedOn = '2026-12-09';

const host = 'openrouter';

/** USD per million tokens, as OpenRouter's pricing page shows it, into micro-USD per million. */
function perMillion(input: number, output: number, cachedInput: number, cacheWrite: number) {
	const micro = (usd: number) => Math.round(usd * 1_000_000);
	return {
		input: micro(input),
		output: micro(output),
		cachedInput: micro(cachedInput),
		cacheWrite: micro(cacheWrite)
	} satisfies TokenPrices;
}

const all = ['tools', 'vision', 'reasoning', 'structured-output'] as const;

export const models: readonly ModelProfile[] = [
	{
		id: 'anthropic/claude-haiku-5.5',
		name: 'Claude Haiku 5.5',
		host,
		maker: 'anthropic',
		contextWindow: 1_000_000,
		maxOutputTokens: 128_000,
		capabilities: all,
		pricing: {
			...perMillion(0.1, 0.5, 0.01, 0.125),
			// Prompts over 100k tokens are billed at five times the rate, for every token.
			longContext: { aboveInputTokens: 100_000, ...perMillion(0.5, 2.5, 0.05, 0.625) }
		}
	},
	{
		id: 'anthropic/claude-sonnet-5.5',
		name: 'Claude Sonnet 5.5',
		host,
		maker: 'anthropic',
		contextWindow: 1_000_000,
		maxOutputTokens: 128_000,
		capabilities: all,
		pricing: perMillion(2, 10, 0.1, 2.5)
	},
	{
		id: 'anthropic/claude-opus-5.5',
		name: 'Claude Opus 5.5',
		host,
		maker: 'anthropic',
		contextWindow: 1_000_000,
		maxOutputTokens: 128_000,
		capabilities: all,
		pricing: perMillion(4, 20, 0.2, 5)
	},
	{
		id: 'anthropic/claude-fable-5.2',
		name: 'Claude Fable 5.2',
		host,
		maker: 'anthropic',
		contextWindow: 1_000_000,
		maxOutputTokens: 128_000,
		capabilities: all,
		pricing: perMillion(8, 40, 0.2, 10)
	},
	{
		id: 'google/gemini-3.8-flash',
		name: 'Gemini 3.8 Flash',
		host,
		maker: 'google',
		contextWindow: 1_048_576,
		maxOutputTokens: 65_536,
		capabilities: all,
		pricing: perMillion(0.825, 4.125, 0.0825, 0.041_666_7)
	},
	{
		id: 'deepseek/deepseek-v4.1-flash',
		name: 'DeepSeek V4.1 Flash',
		host,
		maker: 'deepseek',
		contextWindow: 1_048_576,
		maxOutputTokens: 128_000,
		capabilities: all,
		// No separate cache-write price: writes are billed as ordinary input.
		pricing: perMillion(0.05, 0.48, 0.018, 0.05)
	},
	// Muse Ember's two entries were copied from OpenRouter's list on 2026-12-14.
	{
		id: 'meta/muse-ember-1.1:free',
		name: 'Muse Ember 1.1 (free)',
		host,
		maker: 'meta',
		contextWindow: 1_048_576,
		maxOutputTokens: 524_288,
		capabilities: all,
		// Free, and rate-limited: a call refused for its rate falls through to the next model.
		pricing: perMillion(0, 0, 0, 0)
	},
	{
		id: 'meta/muse-ember',
		name: 'Muse Ember',
		host,
		maker: 'meta',
		contextWindow: 1_048_576,
		maxOutputTokens: 943_718,
		capabilities: all,
		pricing: perMillion(0.1, 0.5, 0.004, 0.125)
	}
];

/**
 * The recommendation, and why (see the module README for the full rationale): Claude Haiku 5.5 for
 * the fast, frequent work, and to start planning (agents stage 6: the first actions are one tool
 * call each, and Sonnet 5.5 stays in the route for when the meters say Haiku's proposals fail);
 * Claude Opus 5.5 for the rare hard problem; Muse Ember for extracting facts. Each route has a model
 * from another maker, so an outage at one lab does not stop an agent from answering.
 */
export const recommended: RoutingPolicy = {
	reply: ['anthropic/claude-haiku-5.5', 'deepseek/deepseek-v4.1-flash'],
	classify: ['anthropic/claude-haiku-5.5', 'deepseek/deepseek-v4.1-flash'],
	summarise: ['anthropic/claude-haiku-5.5', 'google/gemini-3.8-flash'],
	plan: ['anthropic/claude-haiku-5.5', 'google/gemini-3.8-flash', 'anthropic/claude-sonnet-5.5'],
	reason: ['anthropic/claude-opus-5.5', 'anthropic/claude-sonnet-5.5'],
	// Recall (agents recall R1, decision 9; Sam, 2026-12-14): the evaluation set says Muse Ember. Its
	// free 1.1 scored 94.6% / 93.6% and 97.7% / 91.5%; the paid one, 97.8% / 92.6–94.7%; Haiku 5.5,
	// about 82% / 76%. The free one is rate-limited, so the paid one follows it, then Haiku.
	extract: ['meta/muse-ember-1.1:free', 'meta/muse-ember', 'anthropic/claude-haiku-5.5']
};

/**
 * `extra` adds models for a by-hand evaluation only (`scripts/recall-eval.ts`); the app never passes
 * it, so an owner can route only to the models above.
 */
export function createOpenRouterCatalogue(extra: readonly ModelProfile[] = []): ModelCatalogue {
	const listed = [
		...models,
		...extra.filter((model) => !models.some((known) => known.id === model.id))
	];
	const byId = new Map<ModelId, ModelProfile>(listed.map((model) => [model.id, model]));
	return {
		pricedOn,
		list: () => listed,
		find: (id) => byId.get(id),
		recommended: () => recommended
	};
}
