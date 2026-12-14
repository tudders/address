import type { MicroUsd } from './money';

// The owner pays for thinking, so each agent's thinking stops at a cap the owner sets for it. Caps
// are per agent and per day, and a day is a UTC calendar day: the same instant everywhere, so a cap
// resets once for an organisation whose members are in several time zones.
//
// There is no organisation-wide cap. Checking one would put every agent's every thought through one
// shared counter, the bottleneck the per-agent ledger exists to avoid, and the owner's daily exposure
// is already bounded: it is the sum of the agents' caps, which the overview shows.

/** One US dollar a day for each agent until the owner chooses otherwise. */
export const defaultDailyBudget: MicroUsd = 1_000_000;

export const budgetRules = {
	/** A thousand dollars a day: far above any honest setting, low enough to catch a typo. */
	maxDailyMicroUsd: 1_000_000_000
} as const;

export type BudgetVerdict = 'budget_used';

/**
 * Whether a call that may cost `estimate` can start, given what the agent has spent and holds in
 * reservations today. A cap of zero pauses the agent's thinking entirely.
 */
export function admit(spent: MicroUsd, cap: MicroUsd, estimate: MicroUsd): BudgetVerdict | null {
	// Checked apart from the sum: a free model's estimate is 0, which would fit inside a cap of 0.
	if (cap <= 0) return 'budget_used';
	return spent + estimate > cap ? 'budget_used' : null;
}

/** The UTC calendar day an instant falls in, as `YYYY-MM-DD`. */
export function dayOf(at: Date): string {
	return at.toISOString().slice(0, 10);
}

/** The `count` days ending with `today`, oldest first. */
export function daysEnding(today: string, count: number): string[] {
	const end = Date.parse(`${today}T00:00:00.000Z`);
	return Array.from({ length: count }, (_, index) =>
		dayOf(new Date(end - (count - 1 - index) * 86_400_000))
	);
}
