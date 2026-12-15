import type {
	Citation,
	ModelId,
	ModelProfile,
	ReasoningEffort,
	ThinkingMessage,
	TokenUsage,
	ToolCall,
	ToolChoice,
	ToolDefinition
} from '../domain/model';
import type { MicroUsd } from '../domain/money';
import type { AgentKey } from '../domain/routing';
import type { TaskKind } from '../domain/task';

// "Something must be able to run a model on the agent's key." The gateway knows how to reach the
// key's provider and how to open the sealed key the ledger handed over; it knows nothing about budgets or routing,
// and it reads nothing to find a key (stage 5: a model call reads no D1).

export interface ModelRequest {
	readonly organizationId: string;
	/** Who the thought is for, what for, and what asked: labels for the provider's own logs. */
	readonly trace: {
		readonly agent: string;
		readonly task: TaskKind;
		readonly causeId: string | null;
	};
	readonly model: ModelProfile;
	/** The agent's sealed key, from its reservation. Null only while rehearsing without one. */
	readonly key: AgentKey | null;
	readonly messages: readonly ThinkingMessage[];
	/** Tools the model may call (recall R2). */
	readonly tools?: readonly ToolDefinition[];
	/** Sent only with tools. */
	readonly toolChoice?: ToolChoice;
	/**
	 * Offer the model native web search; the model decides whether to search (recall R2, decision
	 * 4). Absent or false: no search is offered.
	 */
	readonly webSearch?: boolean;
	readonly maxOutputTokens: number;
	/** The effort to ask for, already fitted to the model; absent leaves the model its default. */
	readonly reasoning?: ReasoningEffort;
	/** Correlates the provider call with the usage record, e.g. in the provider's own logs. */
	readonly requestId: string;
	readonly signal?: AbortSignal;
	/**
	 * Streaming, when the gateway supports it: called with each piece of the answer as it arrives. A
	 * gateway that cannot stream calls it once with the whole answer. What it is given is
	 * provisional: a failure after some text means the caller discards it (agents stage 8). `think`
	 * adds the attempt number for its own caller; a gateway knows of one call only.
	 */
	readonly onText?: (delta: string) => void;
}

export interface ModelAnswer {
	readonly ok: true;
	readonly text: string;
	readonly tokens: TokenUsage;
	/** What the provider said it charged, when it says. Null means price the tokens from its list. */
	readonly reportedCostMicroUsd: MicroUsd | null;
	/** The model that actually answered, as the provider names it. */
	readonly servedBy: ModelId;
	/** The calls the model made (recall R2). Empty when it answered in text only. */
	readonly toolCalls: readonly ToolCall[];
	/** Web sources the answer drew on (recall R2, decision 4). Empty when it did not search. */
	readonly citations: readonly Citation[];
	/** Web searches the call made, when the provider reports them; null when it does not say. */
	readonly searches: number | null;
}

/**
 * `truncated`: the model stopped at `maxOutputTokens`, so its answer is incomplete or empty (a
 * reasoning model can spend the whole allowance thinking). It was paid for; another model may fit.
 *
 * `screened`: a guardrail in front of the provider (Cloudflare AI Gateway's) blocked the prompt or the
 * answer. Another model behind the same guardrail would be blocked the same way.
 */
export type GatewayFailureKind =
	| 'no_key'
	| 'key_rejected'
	| 'rate_limited'
	| 'unavailable'
	| 'rejected'
	| 'screened'
	| 'truncated'
	| 'error';

export interface ModelFailure {
	readonly ok: false;
	readonly kind: GatewayFailureKind;
	readonly message: string;
	/** Whether another model, or the same one later, could succeed. */
	readonly retryable: boolean;
	/** Some providers charge for a call that failed part-way. */
	readonly reportedCostMicroUsd?: MicroUsd;
}

export interface ModelGateway {
	complete(request: ModelRequest): Promise<ModelAnswer | ModelFailure>;
}
