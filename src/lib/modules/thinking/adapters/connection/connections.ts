import type {
	ReasoningEffort,
	ThinkingMessage,
	ToolChoice,
	ToolDefinition
} from '../../domain/model';

// What thinking needs from a model key, supplied by composition from `integrations` (the only place
// the two modules meet). A key is a connection to any provider that declares the `ai.generate`
// capability; whichever it is, its `chat.converse` and `models.list` operations run through the
// sealed connection, and the credential is opened just-in-time inside the integrations executor.
// Nothing here names a provider.

export interface IntegrationFailure {
	readonly code: string;
	readonly message: string;
	readonly retryable: boolean;
}

export interface ConverseRequest {
	readonly organizationId: string;
	/** The agent's key as its ledger holds it. */
	readonly sealed: string;
	readonly model: string;
	readonly messages: readonly ThinkingMessage[];
	/** Recall R2: as `chat.converse` takes them. */
	readonly tools?: readonly ToolDefinition[];
	readonly toolChoice?: ToolChoice;
	/** Recall R2, decision 4: `chat.converse`'s `webSearch`, offered for the model to use or not. */
	readonly webSearch?: { readonly maxResults?: number };
	readonly maxTokens: number;
	/** Already fitted to the model; absent leaves the model its default. */
	readonly reasoning?: ReasoningEffort;
	readonly requestId: string;
	/** Labels for the provider's or a gateway's logs. Never used to decide anything. */
	readonly trace: { readonly agent: string; readonly task: string; readonly cause?: string };
	/** The list's price, for a gateway's own cost record. */
	readonly price: { readonly inputUsdPerToken: number; readonly outputUsdPerToken: number };
	readonly signal?: AbortSignal;
	/** Each piece of the reply's text as it arrives. Provisional: discard unless the result is ok. */
	readonly onPartial?: (delta: string) => void;
}

export interface ListModelsRequest {
	readonly organizationId: string;
	readonly sealed: string;
	readonly signal?: AbortSignal;
}

export interface ModelConnections {
	/** Runs `chat.converse` through the sealed connection. Never throws: failures come back as results. */
	converse(
		input: ConverseRequest
	): Promise<{ ok: true; value: unknown } | { ok: false; error: IntegrationFailure }>;
	/**
	 * Runs `models.list` through the sealed connection, and says which provider the connection is to.
	 * Never throws.
	 */
	listModels(
		input: ListModelsRequest
	): Promise<
		{ ok: true; value: unknown; provider: string } | { ok: false; error: IntegrationFailure }
	>;
}
