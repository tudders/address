import { toOpenRouterCredentials } from './auth';
import { gatewayRoute, OpenRouterClient, type GatewayExtras, type OpenRouterRole } from './client';
import { manifest } from './manifest';
import { toConversationResult, toGenerationResult, toIntegrationFailure } from './mapper';
import type { AppSettingReader, IntegrationProvider } from '../../../ports/integration-provider';

type ConverseInput = {
	model: string;
	messages: readonly { role: OpenRouterRole; content: string }[];
	maxTokens?: number;
	trace?: { agent?: string; task?: string; cause?: string };
	price?: { inputUsdPerToken?: number; outputUsdPerToken?: number };
};

/**
 * `settings` is the app's configuration (never a tenant's): it decides whether calls go through
 * Cloudflare AI Gateway (`CF_ACCOUNT_ID`, `AI_GATEWAY_ID`, `AI_GATEWAY_TOKEN`) or straight to
 * OpenRouter.
 */
export function createProvider(settings: AppSettingReader = () => undefined): IntegrationProvider {
	const route = gatewayRoute(settings);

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
					const client = new OpenRouterClient(apiKey, context.signal, route);
					const dto = await client.chatComplete(
						{
							model,
							messages: [{ role: 'user', content: prompt }],
							max_tokens: maxTokens
						},
						{ metadata: { org: context.organizationId } }
					);
					return { ok: true, value: toGenerationResult(dto) };
				} catch (error) {
					return { ok: false, error: toIntegrationFailure(error) };
				}
			},
			'chat.converse': async (context, input) => {
				const { model, messages, maxTokens, trace, price } = input as ConverseInput;
				const extras: GatewayExtras = {
					metadata: {
						org: context.organizationId,
						...(trace?.agent ? { agent: trace.agent } : {}),
						...(trace?.task ? { task: trace.task } : {}),
						...(trace?.cause ? { cause: trace.cause } : {})
					},
					...(price?.inputUsdPerToken !== undefined && price.outputUsdPerToken !== undefined
						? {
								customCost: {
									perTokenIn: price.inputUsdPerToken,
									perTokenOut: price.outputUsdPerToken
								}
							}
						: {})
				};
				try {
					const { apiKey } = toOpenRouterCredentials(context.credentials);
					const client = new OpenRouterClient(apiKey, context.signal, route);
					const request = {
						model,
						messages,
						max_tokens: maxTokens,
						usage: { include: true }
					};
					// Streamed only when the executor offered `onPartial`: this operation declares
					// `streams: 'text'`, and the caller asked for the text as it arrives.
					const dto = context.onPartial
						? await client.chatStream(request, extras, context.onPartial)
						: await client.chatComplete(request, extras);
					return { ok: true, value: toConversationResult(dto) };
				} catch (error) {
					return { ok: false, error: toIntegrationFailure(error) };
				}
			}
		}
	};
}
