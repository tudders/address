import type { Citation, ToolCall } from '../../domain/model';
import { usdToMicro } from '../../domain/money';
import type {
	GatewayFailureKind,
	ModelAnswer,
	ModelFailure,
	ModelGateway
} from '../../ports/model-gateway';
import type { ModelConnections } from './connections';

// Runs a model on the agent's own key, whichever provider it is to. The plaintext key never comes
// here: the agent's ledger handed over its key sealed, and the call runs that sealed connection's
// `chat.converse` operation, where the credential is opened just-in-time inside the integrations
// executor. Nothing is looked up, so a model call reads no D1 (agents stage 5). This adapter only
// passes the seal and translates the operation's result.
//
// A provider that reports what it charged puts that in the answer, and that becomes the recorded
// cost. When it is missing, `think` prices the tokens from the provider's list instead.
//
// A caller that wants the answer as it is written gets it through the executor's own streaming
// path (agents stage 8): `onText` goes down as `onPartial`, and the executor still validates the
// whole output and holds it to what was streamed. Text passed up is provisional until then.

/** The `chat.converse` output, already checked against the operation's schema by the executor. */
interface Conversation {
	text: string;
	model: string;
	truncated?: boolean;
	toolCalls?: ToolCall[];
	citations?: Citation[];
	usage: {
		inputTokens: number;
		outputTokens: number;
		cachedInputTokens: number;
		cacheWriteTokens: number;
		costUsd?: number;
		searches?: number;
	};
}

const failureKinds: Readonly<Record<string, GatewayFailureKind>> = {
	authentication: 'key_rejected',
	'rate-limited': 'rate_limited',
	unavailable: 'unavailable',
	'invalid-request': 'rejected',
	// A gateway's guardrails blocked the prompt or the answer.
	blocked: 'screened',
	'provider-error': 'error'
};

/** Micro-USD per million tokens, as USD per token. */
const perToken = (microPerMillion: number) => microPerMillion / 1e12;

export function createConnectionGateway(
	connections: Pick<ModelConnections, 'converse'>
): ModelGateway {
	return {
		async complete(request): Promise<ModelAnswer | ModelFailure> {
			if (!request.key) {
				return {
					ok: false,
					kind: 'no_key',
					message: 'This agent has no model key chosen.',
					retryable: false
				};
			}

			const result = await connections.converse({
				organizationId: request.organizationId,
				sealed: request.key.sealed,
				model: request.model.id,
				messages: request.messages,
				// Recall R2: the tools, and whether this step may call one. A choice means nothing without them.
				...(request.tools && request.tools.length > 0
					? {
							tools: request.tools,
							...(request.toolChoice ? { toolChoice: request.toolChoice } : {})
						}
					: {}),
				// Recall R2, decision 4: search offered with the provider's defaults; the model decides.
				...(request.webSearch ? { webSearch: {} } : {}),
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
			const { costUsd, searches, ...tokens } = conversation.usage;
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
				servedBy: conversation.model || request.model.id,
				toolCalls: conversation.toolCalls ?? [],
				citations: conversation.citations ?? [],
				searches: searches ?? null
			};
		}
	};
}
