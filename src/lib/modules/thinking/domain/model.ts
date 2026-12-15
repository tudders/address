import { tokensPerPriceUnit, type MicroUsd } from './money';

// A model is something that can think for an owner, at a price. Its id is the one the provider
// serves it under (for example `anthropic/claude-haiku-5.5`), because that is the name the owner
// sees on their own bill. Everything else in a profile is what the provider's own list says about
// it, in the app's terms (models stage 1): nothing here is hard-coded, and a field the provider does
// not give is absent, never guessed.

export type ModelId = string;

/**
 * What a model can do. A vocabulary, not a closed set: it grows when a provider describes something
 * new, or when another service for the model is added.
 */
export const modelCapabilities = [
	'tools',
	'search',
	'vision',
	'reasoning',
	'structured-output'
] as const;
export type ModelCapability = (typeof modelCapabilities)[number];

/**
 * How much a reasoning model may think before it answers, least first. `none` asks for no
 * reasoning; a model that must reason is asked for the least it accepts (`fitReasoning`).
 */
export const reasoningEfforts = [
	'none',
	'minimal',
	'low',
	'medium',
	'high',
	'xhigh',
	'max'
] as const;
export type ReasoningEffort = (typeof reasoningEfforts)[number];

/** Economy, standard, or flagship, by the model's input price. Derived, never stored. */
export const modelTiers = ['economy', 'standard', 'flagship'] as const;
export type ModelTier = (typeof modelTiers)[number];

/** Micro-USD per million tokens, for each kind of token a call can be billed for. */
export interface TokenPrices {
	readonly input: MicroUsd;
	readonly output: MicroUsd;
	/** Input tokens served from the provider's prompt cache. The input price when none is given. */
	readonly cachedInput: MicroUsd;
	/** Input tokens written to the prompt cache. The input price when none is given. */
	readonly cacheWrite: MicroUsd;
}

export interface ModelPricing extends TokenPrices {
	/** Some models charge more for every token of a long prompt. */
	readonly longContext?: TokenPrices & { readonly aboveInputTokens: number };
}

/**
 * Every other price the provider publishes. Token prices are micro-USD per million tokens;
 * `perRequest` and `perSearch` are micro-USD each. Absent means not given.
 */
export interface ModelOtherPrices {
	readonly cacheWrite1h?: MicroUsd;
	readonly reasoning?: MicroUsd;
	readonly audioIn?: MicroUsd;
	readonly audioOut?: MicroUsd;
	readonly imageIn?: MicroUsd;
	readonly imageOut?: MicroUsd;
	readonly perRequest?: MicroUsd;
	readonly perSearch?: MicroUsd;
}

/** What a model takes in and gives out: `text`, `image`, `audio`, `video`, `file`. */
export interface ModelModalities {
	readonly input: readonly string[];
	readonly output: readonly string[];
}

export interface ModelTools {
	readonly supported: boolean;
	/** A call can require a tool (or a named one). */
	readonly forced?: boolean;
	/** Several tool calls in one answer. */
	readonly parallel?: boolean;
	/** Strict tool schemas. */
	readonly strict?: boolean;
}

export interface ModelSearch {
	/** Searches the web natively, at the provider's published price per search. */
	readonly supported: boolean;
	/** Takes search options. */
	readonly options?: boolean;
}

export interface ModelReasoning {
	readonly supported: boolean;
	/** Cannot be turned off: asked for none, it does the least it accepts. */
	readonly mandatory?: boolean;
	/** The efforts it accepts. Absent: the provider does not say. */
	readonly efforts?: readonly ReasoningEffort[];
	readonly defaultEffort?: ReasoningEffort;
	/** Whether its reasoning text can be returned. */
	readonly returnsText?: boolean;
}

export interface ModelStructure {
	/** Answers to a JSON Schema. */
	readonly schema: boolean;
	/** Answers in JSON. */
	readonly json: boolean;
}

/** One figure a provider publishes about a model, labelled with where it comes from. */
export interface ModelEvidence {
	readonly source: string;
	readonly name: string;
	readonly value: number;
	readonly rank?: number;
	readonly category?: string;
	/** The one figure the provider publishes as overall quality. */
	readonly general?: boolean;
}

export interface ModelProfile {
	readonly id: ModelId;
	/** The dated id behind an alias or slug, when the provider gives one. */
	readonly version?: string;
	readonly name: string;
	/** Whose list it came from, and who bills the owner's key for it (a provider id). */
	readonly provider: string;
	/** Who made it, e.g. `anthropic`. */
	readonly maker: string;
	readonly description?: string;
	/** ISO date. */
	readonly released?: string;
	/** ISO date, when the provider has announced one. */
	readonly retires?: string;
	readonly knowledgeCutoff?: string;
	readonly openWeights?: boolean;
	readonly contextWindow: number;
	/** The largest answer. The context window when the provider gives none. */
	readonly maxOutputTokens: number;
	readonly perRequestLimits?: Readonly<Record<string, number>>;
	readonly modalities: ModelModalities;
	readonly tools: ModelTools;
	readonly search: ModelSearch;
	readonly reasoning: ModelReasoning;
	readonly structure: ModelStructure;
	/** The sampling parameters it accepts (`temperature`, `top_p`, `seed`, …). */
	readonly sampling: readonly string[];
	/** What `costOf` prices tokens at. */
	readonly pricing: ModelPricing;
	readonly otherPrices: ModelOtherPrices;
	readonly moderated?: boolean;
	readonly evidence: readonly ModelEvidence[];
	/** The provider's original entry, as it came. Shown to the owner; product logic never reads it. */
	readonly source?: unknown;
}

/** What the model can do, in the app's vocabulary. */
export function capabilitiesOf(model: ModelProfile): readonly ModelCapability[] {
	const found: ModelCapability[] = [];
	if (model.tools.supported) found.push('tools');
	if (model.search.supported) found.push('search');
	if (model.modalities.input.includes('image')) found.push('vision');
	if (model.reasoning.supported) found.push('reasoning');
	if (model.structure.schema) found.push('structured-output');
	return found;
}

export function hasCapabilities(model: ModelProfile, needs: readonly ModelCapability[]): boolean {
	const has = capabilitiesOf(model);
	return needs.every((need) => has.includes(need));
}

/** Input price bounds, micro-USD per million tokens: economy ≤ $1, standard ≤ $3, flagship above. */
export const tierRules = { economyUpTo: 1_000_000, standardUpTo: 3_000_000 } as const;

export function tierOf(model: ModelProfile): ModelTier {
	if (model.pricing.input <= tierRules.economyUpTo) return 'economy';
	if (model.pricing.input <= tierRules.standardUpTo) return 'standard';
	return 'flagship';
}

/** Free when every price the provider gives is zero. */
export function isFree(model: ModelProfile): boolean {
	const { input, output, cachedInput, cacheWrite, longContext } = model.pricing;
	const prices: (number | undefined)[] = [input, output, cachedInput, cacheWrite];
	if (longContext) {
		prices.push(longContext.input, longContext.output);
		prices.push(longContext.cachedInput, longContext.cacheWrite);
	}
	prices.push(...Object.values(model.otherPrices));
	return prices.every((price) => price === undefined || price === 0);
}

/**
 * Whether an owner can pick it (Sam, 2026-12-14): text in and out, and it can call tools and search
 * the web. A model without both is never offered and never in a default.
 */
export function isSelectable(model: ModelProfile): boolean {
	return (
		model.modalities.input.includes('text') &&
		model.modalities.output.includes('text') &&
		model.tools.supported &&
		model.search.supported
	);
}

const rank = (effort: ReasoningEffort) => reasoningEfforts.indexOf(effort);

/**
 * The effort to ask a model for, given what the task asked. Nothing asked, or a model that does not
 * reason: nothing is sent. A model that accepts what was asked gets that; otherwise the least it
 * accepts at or above what was asked, else the most it accepts. A model whose efforts are not
 * published gets what was asked.
 */
export function fitReasoning(
	asked: ReasoningEffort | undefined,
	model: ModelProfile
): ReasoningEffort | undefined {
	if (asked === undefined || !model.reasoning.supported) return undefined;
	const accepted = model.reasoning.efforts;
	if (!accepted || accepted.length === 0 || accepted.includes(asked)) return asked;
	const ordered = [...accepted].sort((a, b) => rank(a) - rank(b));
	return ordered.find((effort) => rank(effort) >= rank(asked)) ?? ordered[ordered.length - 1];
}

/**
 * Tokens one call used. `inputTokens` is the whole prompt; `cachedInputTokens` and
 * `cacheWriteTokens` are the parts of it that were read from or written to the prompt cache.
 */
export interface TokenUsage {
	readonly inputTokens: number;
	readonly outputTokens: number;
	readonly cachedInputTokens: number;
	readonly cacheWriteTokens: number;
}

export const noTokens: TokenUsage = {
	inputTokens: 0,
	outputTokens: 0,
	cachedInputTokens: 0,
	cacheWriteTokens: 0
};

function pricesFor(pricing: ModelPricing, inputTokens: number): TokenPrices {
	const long = pricing.longContext;
	return long && inputTokens > long.aboveInputTokens ? long : pricing;
}

/** What the list's prices say a call costs. Rounded up, so a priced call is never free. */
export function costOf(pricing: ModelPricing, usage: TokenUsage): MicroUsd {
	const prices = pricesFor(pricing, usage.inputTokens);
	const cached = Math.min(usage.cachedInputTokens, usage.inputTokens);
	const written = Math.min(usage.cacheWriteTokens, usage.inputTokens - cached);
	const plain = usage.inputTokens - cached - written;
	const scaled =
		plain * prices.input +
		cached * prices.cachedInput +
		written * prices.cacheWrite +
		usage.outputTokens * prices.output;
	return Math.ceil(scaled / tokensPerPriceUnit);
}

/**
 * The most a call can cost: every prompt token at the uncached price and the answer at its cap. This
 * is what is reserved against the budget before the call, so a call can only overshoot a cap by
 * what the prompt estimate missed.
 */
export function worstCaseCost(
	pricing: ModelPricing,
	inputTokens: number,
	maxOutputTokens: number
): MicroUsd {
	return costOf(pricing, {
		inputTokens,
		outputTokens: maxOutputTokens,
		cachedInputTokens: 0,
		cacheWriteTokens: 0
	});
}

/** A call the model made (recall R2). */
export interface ToolCall {
	readonly id: string;
	readonly name: string;
	/** JSON text, as the model wrote it. Never parsed by thinking. */
	readonly arguments: string;
}

/** A tool the model may call (recall R2). */
export interface ToolDefinition {
	readonly name: string;
	readonly description: string;
	/** A JSON Schema for the arguments. */
	readonly parameters: Readonly<Record<string, unknown>>;
}

/** Whether a step may call a tool. `none`: it must answer in text. */
export type ToolChoice = 'auto' | 'none';

/** A web source an answer drew on, when the model searched (recall R2, decision 4). */
export interface Citation {
	readonly url: string;
	readonly title?: string;
}

/**
 * What a model call that may search the web is held for, on top of its prompt and answer (recall R2,
 * decision 4). **An estimate, not a worst case:** the model decides whether to search and how often,
 * with no cap (Sam, 2026-12-15), so there is no worst case to hold. Each call holds
 * `searchesPerCall` searches at the model's `otherPrices.perSearch` and `inputTokensPerSearch` prompt
 * tokens per search at its input price; the settle records what the searches really cost, so a
 * thought can overshoot its hold by its searches as it can by a prompt estimate.
 *
 * Measured by builder E on Sam's key (2026-12-15, the provider's native web search): on the
 * default `plan` model, Muse Spark 1.2, 8 calls that searched made 2–6 searches (mean 3.25) and the
 * search results added 2,500–8,000 prompt tokens a search (mean 4,500; 48k in one call of 6
 * searches), $0.005–0.017 a call; Haiku 5.5 searched once a call, 11,000–15,000 tokens a search,
 * $0.012 a call; models stage 1's recorded call (gpt-6.1-terra) made 3 searches for about 29,000
 * tokens. Held: 4 searches of 10,000 tokens, which covers 7 of the 8 default-model calls in full.
 * A call that did not search cost $0.00014.
 */
export const searchRules = {
	/** Searches held per call. */
	searchesPerCall: 4,
	/** Prompt tokens a search's results add, held at the input price. */
	inputTokensPerSearch: 10_000
} as const;

/** What `searchRules` holds for one call on this model that may search: a search and its tokens. */
export function searchHold(model: ModelProfile): MicroUsd {
	const searches = searchRules.searchesPerCall;
	const tokens = Math.ceil(
		(searches * searchRules.inputTokensPerSearch * model.pricing.input) / tokensPerPriceUnit
	);
	return tokens + searches * (model.otherPrices.perSearch ?? 0);
}

export type ThinkingMessage =
	| { readonly role: 'system' | 'user'; readonly content: string }
	| {
			readonly role: 'assistant';
			/** May be '' when the model only called tools. */
			readonly content: string;
			readonly toolCalls?: readonly ToolCall[];
	  }
	/** The answer to one tool call, by the call's id. */
	| { readonly role: 'tool'; readonly toolCallId: string; readonly content: string };

/**
 * A deliberately generous token estimate made without a tokenizer: about three characters a token
 * plus a few tokens of framing per message. Real English runs nearer four characters a token, so
 * this over-reserves rather than under-reserves. Tool calls' names and arguments count as
 * characters, and so do the tools' schemas when given (recall R2).
 */
export function estimateInputTokens(
	messages: readonly ThinkingMessage[],
	tools: readonly ToolDefinition[] = []
): number {
	let characters = 0;
	for (const message of messages) {
		characters += message.content.length;
		if (message.role === 'assistant') {
			for (const call of message.toolCalls ?? []) {
				characters += call.name.length + call.arguments.length;
			}
		}
	}
	for (const tool of tools) characters += JSON.stringify(tool).length;
	return Math.ceil(characters / 3) + messages.length * 4 + 8;
}

/** Whether the prompt and the longest answer fit in the model's context window. */
export function fits(model: ModelProfile, inputTokens: number, maxOutputTokens: number): boolean {
	return inputTokens + Math.min(maxOutputTokens, model.maxOutputTokens) <= model.contextWindow;
}
