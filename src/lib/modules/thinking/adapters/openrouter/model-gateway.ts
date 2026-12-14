import { usdToMicro } from '../../domain/money';
import type { ThinkingMessage } from '../../domain/model';
import type { ReasoningEffort } from '../../domain/task';
import type {
	GatewayFailureKind,
	ModelAnswer,
	ModelFailure,
	ModelGateway
} from '../../ports/model-gateway';

// Runs a model on the agent's own OpenRouter key. The plaintext key never comes here: the agent's
// ledger handed over its key sealed, and the call runs that sealed connection's `chat.converse`
// operation, where the credential is opened just-in-time inside the integrations executor. Nothing
// is looked up, so a model call reads no D1 (agents stage 5). This adapter only passes the seal and
// translates the operation's result.
//
// `chat.converse` turns on OpenRouter's usage accounting, so an answer carries what OpenRouter
// charged; that becomes the recorded cost. When it is missing, `think` prices the tokens from the
// catalogue instead.
//
// A caller that wants the answer as it is written gets it through the executor's own streaming
// path (agents stage 8): `onText` goes down as `onPartial`, and the executor still validates the
// whole output and holds it to what was streamed. Text passed up is provisional until then.

/** What this adapter needs from the integrations module, supplied in composition. */
export interface OpenRouterConnections {
	/** Runs `chat.converse` through the sealed connection. Never throws: failures come back as results. */
	converse(input: {
		organizationId: string;
		/** The agent's key as its ledger holds it. */
		sealed: string;
		model: string;
		messages: readonly ThinkingMessage[];
		maxTokens: number;
		/** As `ModelRequest.reasoning`. */
		reasoning?: ReasoningEffort;
		requestId: string;
		/** Labels for the AI Gateway's logs (`cf-aig-metadata`). Never used to decide anything. */
		trace: { agent: string; task: string; cause?: string };
		/** The catalogue's price, for the AI Gateway's own cost record (`cf-aig-custom-cost`). */
		price: { inputUsdPerToken: number; outputUsdPerToken: number };
		signal?: AbortSignal;
		/** Each piece of the reply's text as it arrives. Provisional: discard unless the result is ok. */
		onPartial?: (delta: string) => void;
	}): Promise<
		| { ok: true; value: unknown }
		| { ok: false; error: { code: string; message: string; retryable: boolean } }
	>;
}

/** The `chat.converse` output, already checked against the operation's schema by the executor. */
interface Conversation {
	text: string;
	model: string;
	truncated?: boolean;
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
	return {
		host: 'openrouter',

		async complete(request): Promise<ModelAnswer | ModelFailure> {
			if (!request.key) {
				return {
					ok: false,
					kind: 'no_key',
					message: 'This agent has no OpenRouter key chosen.',
					retryable: false
				};
			}

			const result = await connections.converse({
				organizationId: request.organizationId,
				sealed: request.key.sealed,
				model: request.model.id,
				messages: request.messages,
				maxTokens: request.maxOutputTokens,
				...(request.reasoning ? { reasoning: request.reasoning } : {}),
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
				signal: request.signal,
				...(request.onText ? { onPartial: request.onText } : {})
			});

			if (!result.ok) {
				return {
					ok: false,
					kind: failureKinds[result.error.code] ?? 'error',
					message: result.error.message,
					retryable: result.error.retryable
				};
			}

			// The whole output, validated by the executor and equal to anything it streamed.
			const conversation = result.value as Conversation;
			const { costUsd, ...tokens } = conversation.usage;
			// Cut off at the token limit: incomplete, or empty when reasoning used it all. Never an answer;
			// it was paid for, and the next model in the route may fit.
			if (conversation.truncated) {
				return {
					ok: false,
					kind: 'truncated',
					message: 'The model reached its answer length before it finished.',
					retryable: true,
					...(costUsd === undefined ? {} : { reportedCostMicroUsd: usdToMicro(costUsd) })
				};
			}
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
