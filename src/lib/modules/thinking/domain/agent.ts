// Thinking belongs to an agent. Each agent owns its models, its daily budget, and its record of what
// thinking cost, in a ledger of its own; the organisation sees the sum.

/** The agent a thought is for. The id names its ledger; the handle is how people read it. */
export interface AgentRef {
	/** The agent's permanent id, as the agents module issued it. Names the agent's ledger. */
	readonly id: string;
	/** The agent's handle (global and permanent), shown wherever usage is read. */
	readonly handle: string;
}

/** Who a ledger call is for: the agent, and the organisation that owns it and pays. */
export interface LedgerScope {
	readonly organizationId: string;
	readonly agent: AgentRef;
}
