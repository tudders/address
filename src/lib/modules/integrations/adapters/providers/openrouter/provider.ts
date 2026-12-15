import { toOpenRouterCredentials } from './auth';
import {
	gatewayRoute,
	OpenRouterClient,
	type GatewayExtras,
	type OpenRouterChatRequest,
	type OpenRouterMessage,
	type OpenRouterTool,
	type OpenRouterToolChoice
} from './client';
import { manifest } from './manifest';
import {
	toConversationResult,
	toGenerationResult,
	toIntegrationFailure,
	toListedModels
} from './mapper';
import {
	checkConversation,
	type ConverseInput,
	type ConverseMessage,
	type ModelsListOutput,
	type ToolChoice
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
				// The schema cannot say which fields go with which role; a conversation OpenRouter would
				// refuse is refused here, before any call is paid for (recall R2, seam 1).
				const problem = checkConversation(messages);
				if (problem) {
					return {
						ok: false,
						error: { code: 'invalid-request', message: problem, retryable: false }
					};
				}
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
				// Function tools, and search as the server tool beside them (recall R2): the model decides
				// whether and how often to search. The deprecated `web` plug-in searched before every call.
				const offered: OpenRouterTool[] = [
					...(tools ?? []).map((tool) => ({
						type: 'function' as const,
						function: {
							name: tool.name,
							...(tool.description ? { description: tool.description } : {}),
							parameters: tool.parameters
						}
					})),
					...(webSearch
						? [
								{
									type: 'openrouter:web_search' as const,
									parameters: {
										engine: 'native' as const,
										...(webSearch.maxResults ? { max_results: webSearch.maxResults } : {})
									}
								}
							]
						: [])
				];
				// `none` (the loop's last step must answer in text, and not search) is sent as no tools at
				// all. Muse Spark 1.2, the default `plan` model on 2026-12-15, refuses every `tool_choice`
				// but `auto` with a 400 although its listing names `tool_choice`, while every model on
				// the default routes answers a conversation that holds earlier calls with no tools offered
				// (builder E's live check). No tools means no call and no search, which is what `none` says.
				const answerInText = toolChoice === 'none';
				// The effort is sent as given: the caller fits it to what the model accepts (models
				// stage 1), so a refusal is the caller's to see, not something to retry here.
				const request: OpenRouterChatRequest = {
					model,
					messages: messages.map(toOpenRouterMessage),
					max_tokens: maxTokens,
					...(reasoning ? { reasoning: { effort: reasoning } } : {}),
					...(offered.length > 0 && !answerInText ? { tools: offered } : {}),
					...(toolChoice && !answerInText ? { tool_choice: toolChoiceOf(toolChoice) } : {}),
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
 * A message as OpenRouter takes it (recall R2, seam 1). An assistant message's calls go as
 * `tool_calls` in the function shape, its content `null` when it said nothing; a `tool` message
 * answers its call by `tool_call_id`. `parallel_tool_calls` is never sent: the model's default.
 */
function toOpenRouterMessage(message: ConverseMessage): OpenRouterMessage {
	if (message.role === 'tool') {
		return { role: 'tool', tool_call_id: message.toolCallId, content: message.content };
	}
	if (message.role === 'assistant' && message.toolCalls && message.toolCalls.length > 0) {
		return {
			role: 'assistant',
			content: message.content || null,
			tool_calls: message.toolCalls.map((call) => ({
				id: call.id,
				type: 'function' as const,
				function: { name: call.name, arguments: call.arguments }
			}))
		};
	}
	return { role: message.role, content: message.content };
}

function toolChoiceOf(choice: ToolChoice): OpenRouterToolChoice {
	return typeof choice === 'string'
		? choice
		: { type: 'function', function: { name: choice.name } };
}
