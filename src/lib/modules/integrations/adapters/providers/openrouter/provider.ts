import { toOpenRouterCredentials } from './auth';
import { OpenRouterClient } from './client';
import { manifest } from './manifest';
import { toGenerationResult, toIntegrationFailure } from './mapper';
import type { IntegrationProvider } from '../../../ports/integration-provider';

export function createProvider(): IntegrationProvider {
	return {
		manifest,
		async testConnection(context) {
			try {
				toOpenRouterCredentials(context.credentials);
				return { ok: true, value: undefined };
			} catch (error) {
				return { ok: false, error: toIntegrationFailure(error) };
			}
		},
		operations: {
			'chat.complete': async (context, input) => {
				const { model, prompt, maxTokens } = input as {
					model: string;
					prompt: string;
					maxTokens?: number;
				};
				try {
					const { apiKey } = toOpenRouterCredentials(context.credentials);
					const client = new OpenRouterClient(apiKey, context.signal);
					const dto = await client.chatComplete({
						model,
						messages: [{ role: 'user', content: prompt }],
						max_tokens: maxTokens
					});
					return { ok: true, value: toGenerationResult(dto) };
				} catch (error) {
					return { ok: false, error: toIntegrationFailure(error) };
				}
			}
		}
	};
}
