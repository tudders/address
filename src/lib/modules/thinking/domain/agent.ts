// Thinking belongs to an agent. Each agent owns its models, its daily budget, and its record of what
// thinking cost, in a ledger of its own; the organisation sees the sum.

/** The agent a thought is for. The id names its ledger and keys its usage; the name is a label. */
export interface AgentRef {
	/** The agent's permanent id, as the agents module issued it. Names the agent's ledger. */
	readonly id: string;
	/** The agent's name as it was when it last thought. Not unique; for people reading usage. */
	readonly name: string;
	/**
	 * Where the agent's home lives, so its ledger is created beside it. Null (no jurisdiction) for
	 * every agent today; see agents stage 4.
	 */
	readonly jurisdiction?: 'eu' | 'fedramp' | null;
}

/** Who a ledger call is for: the agent, and the organisation that owns it and pays. */
export interface LedgerScope {
	readonly organizationId: string;
	readonly agent: AgentRef;
}
