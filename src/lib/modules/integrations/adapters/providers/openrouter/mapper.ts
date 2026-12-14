import { gatewayCodes, OpenRouterHttpError, type OpenRouterChatResponse } from './client';
import type { GenerationResult } from '../../../ports/language-model';
import type { IntegrationFailure } from '../../../domain/integration-result';

// Translates OpenRouter DTOs into capability values and vendor errors into the shared failure shape.
// Nothing vendor-shaped crosses this boundary.

export function toGenerationResult(dto: OpenRouterChatResponse): GenerationResult {
	return {
		text: dto.choices[0]?.message.content ?? '',
		model: dto.model
	};
}

/** The `chat.converse` output: the reply plus usage accounting, in the operation's own words. */
export type ConversationResult = GenerationResult & {
	/** Present, and true, when the answer stopped at the token limit: it is incomplete or empty. */
	truncated?: true;
	usage: {
		inputTokens: number;
		outputTokens: number;
		cachedInputTokens: number;
		cacheWriteTokens: number;
		costUsd?: number;
	};
};

const whole = (value: number | undefined) =>
	typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;

export function toConversationResult(dto: OpenRouterChatResponse): ConversationResult {
	const usage = dto.usage ?? {};
	const cost = usage.cost;
	return {
		...toGenerationResult(dto),
		...(dto.choices[0]?.finish_reason === 'length' ? { truncated: true as const } : {}),
		usage: {
			inputTokens: whole(usage.prompt_tokens),
			outputTokens: whole(usage.completion_tokens),
			cachedInputTokens: whole(usage.prompt_tokens_details?.cached_tokens),
			cacheWriteTokens: whole(usage.prompt_tokens_details?.cache_write_tokens),
			...(typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? { costUsd: cost } : {})
		}
	};
}

export function toIntegrationFailure(error: unknown): IntegrationFailure {
	if (error instanceof OpenRouterHttpError) {
		// The AI Gateway answered, not OpenRouter.
		if (error.gatewayCode === gatewayCodes.promptBlocked) {
			return {
				code: 'blocked',
				message: "The AI Gateway's guardrails blocked the prompt.",
				retryable: false
			};
		}
		if (error.gatewayCode === gatewayCodes.responseBlocked) {
			return {
				code: 'blocked',
				message: "The AI Gateway's guardrails blocked the model's answer.",
				retryable: false
			};
		}
		if (error.gatewayCode === gatewayCodes.unauthorized) {
			// The app's gateway token, not the tenant's key: the tenant cannot fix this by reconnecting.
			return {
				code: 'provider-error',
				message: "The AI Gateway rejected the app's gateway token.",
				retryable: false
			};
		}
		if (error.status === 401 || error.status === 403) {
			return {
				code: 'authentication',
				message: 'OpenRouter rejected the API key.',
				retryable: false
			};
		}
		if (error.status === 429) {
			return { code: 'rate-limited', message: 'OpenRouter rate limit reached.', retryable: true };
		}
		if (error.status === 400) {
			return {
				code: 'invalid-request',
				message: error.detail || 'OpenRouter rejected the request.',
				retryable: false
			};
		}
		if (error.status >= 500) {
			return { code: 'unavailable', message: 'OpenRouter is unavailable.', retryable: true };
		}
		return {
			code: 'provider-error',
			message: `OpenRouter error ${error.status}.`,
			retryable: false
		};
	}
	return {
		code: 'provider-error',
		message: error instanceof Error ? error.message : 'Unknown OpenRouter error.',
		retryable: false
	};
}
