import {
	checkConversation,
	type Citation,
	type ConverseInput,
	type ConverseOutput,
	type ListedModel,
	type ModelsListOutput,
	type ToolCall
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
//   call:<tool>       `chat.converse` calls that tool when it is offered (recall R2; any number)
//
// `chat.converse` answers `<name> (<id>) answered: "<the last user message>"`, the same every time.
// With `call:<tool>` in the key, that tool offered, a tool choice other than `none`, and a last
// message that is not a tool's answer, it answers no text and one call, `{ id: 'call-1', name:
// <tool>, arguments: '{}' }`. After a tool's answer it says `<name> (<id>) called <tool>: "<the
// answer>"`, so a test can drive a whole loop and see the answer reach the model. A forced tool choice
// (`required`, or one by name) is always obeyed, with id `call_test_1`. Asked to search, it cites one
// source and reports one search.

type Steering = {
	readonly drops: ReadonlySet<string>;
	readonly failList: boolean;
	readonly calls: ReadonlySet<string>;
};

/** What the key asks of the provider. Ids are separated by whitespace, commas, or semicolons. */
export function steeringOf(apiKey: string): Steering {
	const drops = new Set([...apiKey.matchAll(/drop:([^\s,;]+)/g)].map((match) => match[1]));
	const calls = new Set([...apiKey.matchAll(/call:([^\s,;]+)/g)].map((match) => match[1]));
	return { drops, failList: /(^|[\s,;])fail-list($|[\s,;])/.test(apiKey), calls };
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

				const problem = checkConversation(request.messages);
				if (problem) return refused('invalid-request', problem);

				const toolCalls = toolCallsFor(request, steering);
				const text = toolCalls.length > 0 && !forced(request) ? '' : textFor(request, model);
				if (context.onPartial && text) {
					for (const word of text.split(/(?<= )/)) context.onPartial(word);
				}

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

const forced = (request: ConverseInput) =>
	request.toolChoice === 'required' || typeof request.toolChoice === 'object';

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 160);

/** After a tool's answer: the tool it called and what it answered. Otherwise the last user message. */
function textFor(request: ConverseInput, model: ListedModel): string {
	const last = request.messages[request.messages.length - 1];
	if (last?.role === 'tool') {
		const call = request.messages
			.flatMap((message) => (message.role === 'assistant' ? (message.toolCalls ?? []) : []))
			.find((made) => made.id === last.toolCallId);
		return `${model.name} (${model.id}) called ${call?.name ?? 'a tool'}: "${oneLine(last.content)}"`;
	}
	const heard = [...request.messages].reverse().find((message) => message.role === 'user');
	return `${model.name} (${model.id}) answered: "${oneLine(heard?.content ?? '')}"`;
}

/**
 * One call, with empty arguments: the tool a forced choice names (or the first), or, when the key
 * says `call:<tool>`, that tool is offered, the choice allows it, and the last message is not a tool's
 * answer, that tool.
 */
function toolCallsFor(request: ConverseInput, steering: Steering): ToolCall[] {
	const choice = request.toolChoice;
	const tools = request.tools ?? [];
	if (tools.length === 0 || choice === 'none') return [];
	if (choice === 'required' || typeof choice === 'object') {
		const name = typeof choice === 'object' ? choice.name : tools[0].name;
		return [{ id: 'call_test_1', name, arguments: '{}' }];
	}
	if (request.messages[request.messages.length - 1]?.role === 'tool') return [];
	const offered = tools.find((tool) => steering.calls.has(tool.name));
	return offered ? [{ id: 'call-1', name: offered.name, arguments: '{}' }] : [];
}
