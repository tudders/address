import type { ModelId, ModelProfile, ThinkingMessage, TokenUsage } from '../domain/model';
import type { MicroUsd } from '../domain/money';
import type { TaskKind } from '../domain/task';

// "Something must be able to run a model on the owner's key." The gateway knows how to reach a host
// and whose key to use; it knows nothing about budgets or routing.

export interface ModelRequest {
	readonly organizationId: string;
	/** Who the thought is for, what for, and what asked: labels for the host's own logs. */
	readonly trace: {
		readonly agent: string;
		readonly task: TaskKind;
		readonly causeId: string | null;
	};
	readonly model: ModelProfile;
	readonly messages: readonly ThinkingMessage[];
	readonly maxOutputTokens: number;
	/** Correlates the host call with the usage record, e.g. in the host's own logs. */
	readonly requestId: string;
	readonly signal?: AbortSignal;
	/**
	 * Streaming, when the gateway supports it: called with each piece of the answer as it arrives. A
	 * gateway that cannot stream calls it once with the whole answer.
	 */
	readonly onText?: (delta: string) => void;
}

export interface ModelAnswer {
	readonly ok: true;
	readonly text: string;
	readonly tokens: TokenUsage;
	/** What the host said it charged, when it says. Null means price the tokens from the catalogue. */
	readonly reportedCostMicroUsd: MicroUsd | null;
	/** The model that actually answered, as the host names it. */
	readonly servedBy: ModelId;
}

/**
 * `screened`: a guardrail in front of the host (Cloudflare AI Gateway's) blocked the prompt or the
 * answer. Another model behind the same guardrail would be blocked the same way.
 */
export type GatewayFailureKind =
	'no_key' | 'key_rejected' | 'rate_limited' | 'unavailable' | 'rejected' | 'screened' | 'error';

export interface ModelFailure {
	readonly ok: false;
	readonly kind: GatewayFailureKind;
	readonly message: string;
	/** Whether another model, or the same one later, could succeed. */
	readonly retryable: boolean;
	/** Some hosts charge for a call that failed part-way. */
	readonly reportedCostMicroUsd?: MicroUsd;
}

export interface ModelGateway {
	/** The host whose models this gateway runs, matching `ModelProfile.host`. */
	readonly host: string;
	/** Whether the organisation has a key this gateway can use. A cheap read; no model is called. */
	connected(organizationId: string): Promise<boolean>;
	complete(request: ModelRequest): Promise<ModelAnswer | ModelFailure>;
}
