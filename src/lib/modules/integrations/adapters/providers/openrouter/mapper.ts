import { OpenRouterHttpError, type OpenRouterChatResponse } from './client';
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

export function toIntegrationFailure(error: unknown): IntegrationFailure {
	if (error instanceof OpenRouterHttpError) {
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
