import { toOpenRouterCredentials } from './auth';
import {
	gatewayRoute,
	OpenRouterClient,
	type GatewayExtras,
	type OpenRouterChatRequest,
	type OpenRouterMessage,
	type OpenRouterToolChoice
} from './client';
import { manifest } from './manifest';
import {
	toConversationResult,
	toGenerationResult,
	toIntegrationFailure,
	toListedModels
} from './mapper';
import type {
	ConverseInput,
	ConverseMessage,
	ModelsListOutput,
	ToolChoice
} from '../../../domain/ai-generate';
import type { AppSettingReader, IntegrationProvider } from '../../../ports/integration-provider';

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
				const {
					model,
					messages,
					maxTokens,
					reasoning,
					trace,
					price,
					tools,
					toolChoice,
					webSearch
				} = input as ConverseInput;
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
				// The effort is sent as given: the caller fits it to what the model accepts (models
				// stage 1), so a refusal is the caller's to see, not something to retry here.
				const request: OpenRouterChatRequest = {
					model,
					messages: messages.map(toOpenRouterMessage),
					max_tokens: maxTokens,
					...(reasoning ? { reasoning: { effort: reasoning } } : {}),
					...(tools && tools.length > 0
						? {
								tools: tools.map((tool) => ({
									type: 'function' as const,
									function: {
										name: tool.name,
										...(tool.description ? { description: tool.description } : {}),
										parameters: tool.parameters
									}
								}))
							}
						: {}),
					...(toolChoice ? { tool_choice: toolChoiceOf(toolChoice) } : {}),
					// The model's own search, never a substitute engine: a model without native search
					// answers without searching.
					...(webSearch
						? {
								plugins: [
									{
										id: 'web' as const,
										engine: 'native' as const,
										...(webSearch.maxResults ? { max_results: webSearch.maxResults } : {})
									}
								]
							}
						: {}),
					usage: { include: true }
				};
				try {
					const { apiKey } = toOpenRouterCredentials(context.credentials);
					const client = new OpenRouterClient(apiKey, context.signal, route);
					// Streamed only when the executor offered `onPartial`: this operation declares
					// `streams: 'text'`, and the caller asked for the text as it arrives.
					const dto = context.onPartial
						? await client.chatStream(request, extras, context.onPartial)
						: await client.chatComplete(request, extras);
					return { ok: true, value: toConversationResult(dto) };
				} catch (error) {
					return { ok: false, error: toIntegrationFailure(error) };
				}
			},
			'models.list': async (context) => {
				try {
					const { apiKey } = toOpenRouterCredentials(context.credentials);
					const client = new OpenRouterClient(apiKey, context.signal, route);
					const value: ModelsListOutput = { models: toListedModels(await client.listModels()) };
					return { ok: true, value };
				} catch (error) {
					return { ok: false, error: toIntegrationFailure(error) };
				}
			}
		}
	};
}

/**
 * A message as OpenRouter takes it. Recall R2 (seam 1, workstream A) maps an assistant message's
 * `toolCalls` to `tool_calls` and a `tool` message to `{ role: 'tool', tool_call_id, content }`;
 * until then the contract's schema refuses both before a provider sees them.
 */
function toOpenRouterMessage(message: ConverseMessage): OpenRouterMessage {
	if (message.role === 'tool' || (message.role === 'assistant' && message.toolCalls)) {
		throw new Error('R2: not built (workstream A)');
	}
	return { role: message.role, content: message.content };
}

function toolChoiceOf(choice: ToolChoice): OpenRouterToolChoice {
	return typeof choice === 'string'
		? choice
		: { type: 'function', function: { name: choice.name } };
}
