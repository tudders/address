import type { AgentBudget, DailyTotal } from '../domain/usage';

// "Something must show the owner every agent's thinking at once, in one read." Each agent's ledger is
// the truth for that agent; it reports its daily totals to its organisation's rollup as it goes, so
// the overview never has to wake every agent. The rollup can lag a ledger by moments, and a report
// that never arrived leaves the overview short until the agent's next one.

export interface RollupSnapshot {
	/** Every agent that has reported, with its daily cap. */
	readonly agents: readonly AgentBudget[];
	/** Daily totals for the requested days, for every reporting agent (`agent` is the agent id). */
	readonly totals: readonly DailyTotal[];
}

export interface UsageRollup {
	read(organizationId: string, fromDay: string, toDay: string): Promise<RollupSnapshot>;
}
