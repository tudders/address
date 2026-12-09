import { tokensPerPriceUnit, type MicroUsd } from './money';

// A model is something that can think for an owner, at a price. Its id is the slug the host serves
// it under (for example `anthropic/claude-haiku-5.5`), because that is the name the owner sees on
// their own bill.

export type ModelId = string;

export const modelCapabilities = ['tools', 'vision', 'reasoning', 'structured-output'] as const;
export type ModelCapability = (typeof modelCapabilities)[number];

/** Micro-USD per million tokens, for each kind of token a call can be billed for. */
export interface TokenPrices {
	readonly input: MicroUsd;
	readonly output: MicroUsd;
	/** Input tokens served from the host's prompt cache. */
	readonly cachedInput: MicroUsd;
	/** Input tokens written to the prompt cache. Zero when the host does not bill cache writes. */
	readonly cacheWrite: MicroUsd;
}

export interface ModelPricing extends TokenPrices {
	/** Some models charge more for every token of a long prompt. */
	readonly longContext?: TokenPrices & { readonly aboveInputTokens: number };
}

export interface ModelProfile {
	readonly id: ModelId;
	readonly name: string;
	/** Who serves the model and bills the owner's key: the gateway's host, e.g. `openrouter`. */
	readonly host: string;
	/** Who made it, e.g. `anthropic`. */
	readonly maker: string;
	readonly contextWindow: number;
	readonly maxOutputTokens: number;
	readonly pricing: ModelPricing;
	readonly capabilities: readonly ModelCapability[];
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

/** What the catalogue says a call costs. Rounded up, so a priced call is never free. */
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

export interface ThinkingMessage {
	readonly role: 'system' | 'user' | 'assistant';
	readonly content: string;
}

/**
 * A deliberately generous token estimate made without a tokenizer: about three characters a token
 * plus a few tokens of framing per message. Real English runs nearer four characters a token, so
 * this over-reserves rather than under-reserves.
 */
export function estimateInputTokens(messages: readonly ThinkingMessage[]): number {
	let characters = 0;
	for (const message of messages) characters += message.content.length;
	return Math.ceil(characters / 3) + messages.length * 4 + 8;
}

/** Whether the prompt and the longest answer fit in the model's context window. */
export function fits(model: ModelProfile, inputTokens: number, maxOutputTokens: number): boolean {
	return inputTokens + Math.min(maxOutputTokens, model.maxOutputTokens) <= model.contextWindow;
}
