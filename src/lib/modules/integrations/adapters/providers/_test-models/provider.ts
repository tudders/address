import type {
	Citation,
	ConverseInput,
	ConverseOutput,
	ListedModel,
	ModelsListOutput,
	ToolCall
} from '../../../domain/ai-generate';
import type { IntegrationManifest } from '../../../domain/integration-manifest';
import type { IntegrationFailure } from '../../../domain/integration-result';
import type { IntegrationProvider } from '../../../ports/integration-provider';

// The engine behind the E2E model providers, `test-models-a` and `test-models-b` (models stage 1).
// They implement the `ai.generate` contract over a fixed list and answer in-process: no request
// leaves the Worker. Their manifests are `testOnly`, so outside `APP_ENV=test` they do not exist
// (the catalogue does not list them and the loader refuses them). This folder starts with `_`, so the
// registry generator and the provider-layout check pass over it: it is shared code, not a provider.
//
// The API key steers them, so an E2E run needs no global state:
//
//   drop:<model-id>   `models.list` leaves that model out, and `chat.converse` refuses it (any number)
//   fail-list         `models.list` fails as `unavailable`
//
// `chat.converse` answers `<name> (<id>) answered: "<the last user message>"`, the same every time.

type Steering = { readonly drops: ReadonlySet<string>; readonly failList: boolean };

/** What the key asks of the provider. Ids are separated by whitespace, commas, or semicolons. */
export function steeringOf(apiKey: string): Steering {
	const drops = new Set([...apiKey.matchAll(/drop:([^\s,;]+)/g)].map((match) => match[1]));
	return { drops, failList: /(^|[\s,;])fail-list($|[\s,;])/.test(apiKey) };
}

const refused = (code: IntegrationFailure['code'], message: string, retryable = false) => ({
	ok: false as const,
	error: { code, message, retryable }
});

/** Whole tokens for a text, roughly as a model counts them: one per four characters. */
const tokensIn = (text: string) => Math.ceil(text.length / 4);

export function createTestModelsProvider(
	manifest: IntegrationManifest,
	models: readonly ListedModel[]
): IntegrationProvider {
	const keyOf = (credentials: Readonly<Record<string, string>>) => credentials.apiKey?.trim() ?? '';

	return {
		manifest,
		async testConnection(context) {
			return keyOf(context.credentials)
				? { ok: true, value: undefined }
				: refused('authentication', `${manifest.displayName} needs an API key.`);
		},
		operations: {
			'models.list': async (context) => {
				const steering = steeringOf(keyOf(context.credentials));
				if (steering.failList) {
					return refused(
						'unavailable',
						`${manifest.displayName}'s list is failing (fail-list).`,
						true
					);
				}
				const value: ModelsListOutput = {
					models: structuredClone(models.filter((model) => !steering.drops.has(model.id)))
				};
				return { ok: true, value };
			},
			'chat.converse': async (context, input) => {
				const request = input as ConverseInput;
				const steering = steeringOf(keyOf(context.credentials));
				const model = models.find(
					(listed) => listed.id === request.model && !steering.drops.has(listed.id)
				);
				if (!model) {
					return refused(
						'invalid-request',
						`"${request.model}" is not offered by ${manifest.displayName}.`
					);
				}
				if (!model.modalities.output.includes('text')) {
					return refused('invalid-request', `${model.name} does not answer in text.`);
				}

				const heard = [...request.messages].reverse().find((message) => message.role === 'user');
				const said = (heard?.content ?? '').replace(/\s+/g, ' ').trim().slice(0, 160);
				const text = `${model.name} (${model.id}) answered: "${said}"`;
				if (context.onPartial) {
					for (const word of text.split(/(?<= )/)) context.onPartial(word);
				}

				const toolCalls = toolCallsFor(request);
				const citations: Citation[] = request.webSearch
					? [{ url: 'https://example.com/test-models/search', title: 'A test search result' }]
					: [];
				const searches = request.webSearch ? 1 : undefined;
				const inputTokens = tokensIn(request.messages.map((message) => message.content).join('\n'));
				const outputTokens = tokensIn(text);
				const costUsd =
					(inputTokens * model.prices.input + outputTokens * model.prices.output) / 1_000_000 +
					(searches ?? 0) * (model.prices.perSearchUsd ?? 0);

				const value: ConverseOutput = {
					text,
					model: model.id,
					...(toolCalls.length > 0 ? { toolCalls } : {}),
					...(citations.length > 0 ? { citations } : {}),
					usage: {
						inputTokens,
						outputTokens,
						cachedInputTokens: 0,
						cacheWriteTokens: 0,
						costUsd,
						...(searches === undefined ? {} : { searches })
					}
				};
				return { ok: true, value };
			}
		}
	};
}

/** One call, with empty arguments, when the caller requires a tool: the named one, or the first. */
function toolCallsFor(request: ConverseInput): ToolCall[] {
	const choice = request.toolChoice;
	if (!request.tools?.length || !choice || choice === 'auto' || choice === 'none') return [];
	const name = typeof choice === 'object' ? choice.name : request.tools[0].name;
	return [{ id: 'call_test_1', name, arguments: '{}' }];
}
