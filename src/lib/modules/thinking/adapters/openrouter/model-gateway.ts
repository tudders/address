import { usdToMicro } from '../../domain/money';
import type { ThinkingMessage } from '../../domain/model';
import type {
	GatewayFailureKind,
	ModelAnswer,
	ModelFailure,
	ModelGateway
} from '../../ports/model-gateway';

// Runs a model on the organisation's own OpenRouter key. The key never comes here: the owner
// connected OpenRouter under Integrations, and the call runs through that connection's
// `chat.converse` operation, where the credential is resolved just-in-time inside the integrations
// executor. This adapter only knows the connection id and translates the operation's result.
//
// `chat.converse` turns on OpenRouter's usage accounting, so an answer carries what OpenRouter
// charged; that becomes the recorded cost. When it is missing, `think` prices the tokens from the
// catalogue instead.

/** What this adapter needs from the integrations module, supplied in composition. */
export interface OpenRouterConnections {
	/** The id of the organisation's active OpenRouter connection, or null if it has none. */
	find(organizationId: string): Promise<string | null>;
	/** Runs `chat.converse` through the connection. Never throws: failures come back as results. */
	converse(input: {
		organizationId: string;
		connectionId: string;
		model: string;
		messages: readonly ThinkingMessage[];
		maxTokens: number;
		requestId: string;
		/** Labels for the AI Gateway's logs (`cf-aig-metadata`). Never used to decide anything. */
		trace: { agent: string; task: string; cause?: string };
		/** The catalogue's price, for the AI Gateway's own cost record (`cf-aig-custom-cost`). */
		price: { inputUsdPerToken: number; outputUsdPerToken: number };
		signal?: AbortSignal;
	}): Promise<
		| { ok: true; value: unknown }
		| { ok: false; error: { code: string; message: string; retryable: boolean } }
	>;
}

/** The `chat.converse` output, already checked against the operation's schema by the executor. */
interface Conversation {
	text: string;
	model: string;
	usage: {
		inputTokens: number;
		outputTokens: number;
		cachedInputTokens: number;
		cacheWriteTokens: number;
		costUsd?: number;
	};
}

const failureKinds: Readonly<Record<string, GatewayFailureKind>> = {
	authentication: 'key_rejected',
	'rate-limited': 'rate_limited',
	unavailable: 'unavailable',
	'invalid-request': 'rejected',
	// The AI Gateway's guardrails blocked the prompt or the answer.
	blocked: 'screened',
	'provider-error': 'error'
};

/** Micro-USD per million tokens, as USD per token. */
const perToken = (microPerMillion: number) => microPerMillion / 1e12;

export function createOpenRouterGateway(connections: OpenRouterConnections): ModelGateway {
	// One lookup per organisation per gateway: `connected` and `complete` in the same request share it.
	const found = new Map<string, Promise<string | null>>();
	const connectionOf = (organizationId: string) => {
		let lookup = found.get(organizationId);
		if (!lookup) {
			lookup = connections.find(organizationId);
			found.set(organizationId, lookup);
			lookup.catch(() => found.delete(organizationId));
		}
		return lookup;
	};

	return {
		host: 'openrouter',

		async connected(organizationId) {
			return (await connectionOf(organizationId)) !== null;
		},

		async complete(request): Promise<ModelAnswer | ModelFailure> {
			const connectionId = await connectionOf(request.organizationId);
			if (!connectionId) {
				return {
					ok: false,
					kind: 'no_key',
					message: 'No OpenRouter key is connected.',
					retryable: false
				};
			}

			const result = await connections.converse({
				organizationId: request.organizationId,
				connectionId,
				model: request.model.id,
				messages: request.messages,
				maxTokens: request.maxOutputTokens,
				requestId: request.requestId,
				trace: {
					agent: request.trace.agent,
					task: request.trace.task,
					...(request.trace.causeId ? { cause: request.trace.causeId } : {})
				},
				price: {
					inputUsdPerToken: perToken(request.model.pricing.input),
					outputUsdPerToken: perToken(request.model.pricing.output)
				},
				signal: request.signal
			});

			if (!result.ok) {
				return {
					ok: false,
					kind: failureKinds[result.error.code] ?? 'error',
					message: result.error.message,
					retryable: result.error.retryable
				};
			}

			// Not streamed: the integrations executor validates a whole output. One piece, whole.
			const conversation = result.value as Conversation;
			request.onText?.(conversation.text);
			const { costUsd, ...tokens } = conversation.usage;
			return {
				ok: true,
				text: conversation.text,
				tokens,
				reportedCostMicroUsd: costUsd === undefined ? null : usdToMicro(costUsd),
				servedBy: conversation.model || request.model.id
			};
		}
	};
}
