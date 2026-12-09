import type { LedgerScope } from '../domain/agent';
import { dayOf, daysEnding } from '../domain/budget';
import { LedgerUnavailableError } from '../domain/errors';
import type { MicroUsd } from '../domain/money';
import { summarise, type AgentBudget, type UsageRecord, type UsageReport } from '../domain/usage';
import type { ThinkingDependencies } from './dependencies';

export const usageRules = { defaultDays: 7, maxDays: 31, recent: 20 } as const;

export interface BudgetView {
	/** The agent's cap; in the overview, the sum of every reporting agent's cap. */
	readonly dailyMicroUsd: MicroUsd;
	readonly spentTodayMicroUsd: MicroUsd;
	readonly remainingTodayMicroUsd: MicroUsd;
}

export interface UsageView {
	readonly report: UsageReport;
	readonly budget: BudgetView;
	readonly recent: readonly UsageRecord[];
}

export interface AgentOverview extends AgentBudget {
	readonly todayMicroUsd: MicroUsd;
	readonly windowMicroUsd: MicroUsd;
	readonly calls: number;
}

export interface OverviewView {
	readonly report: UsageReport;
	/** The owner's whole daily exposure: every reporting agent's cap, added up. */
	readonly budget: BudgetView;
	/** Every agent that has reported, costliest today first. */
	readonly agents: readonly AgentOverview[];
}

const spanOf = (days: number) => Math.min(Math.max(Math.trunc(days), 1), usageRules.maxDays);

const budgetOf = (daily: MicroUsd, spent: MicroUsd): BudgetView => ({
	dailyMicroUsd: daily,
	spentTodayMicroUsd: spent,
	remainingTodayMicroUsd: Math.max(0, daily - spent)
});

/** One agent's thinking: today and the last `days` days, against its budget, with its latest calls. */
export async function viewUsage(
	deps: ThinkingDependencies,
	scope: LedgerScope,
	days: number = usageRules.defaultDays
): Promise<UsageView> {
	const span = spanOf(days);
	const today = dayOf(deps.now());
	const [from] = daysEnding(today, span);

	try {
		const [totals, recent, settings] = await Promise.all([
			deps.ledger.totals(scope, from, today),
			deps.ledger.recent(scope, usageRules.recent),
			deps.settings.read(scope)
		]);
		const report = summarise(totals, today, span);
		return {
			report,
			recent,
			budget: budgetOf(settings.dailyBudgetMicroUsd, report.totals.today.costMicroUsd)
		};
	} catch {
		throw new LedgerUnavailableError();
	}
}

/**
 * Every agent's thinking in the organisation, from the rollup each agent's ledger reports to: one
 * read, however many agents there are. It can lag the agents' own ledgers by moments.
 */
export async function viewOverview(
	deps: ThinkingDependencies,
	organizationId: string,
	days: number = usageRules.defaultDays
): Promise<OverviewView> {
	const span = spanOf(days);
	const today = dayOf(deps.now());
	const [from] = daysEnding(today, span);

	let snapshot;
	try {
		snapshot = await deps.rollup.read(organizationId, from, today);
	} catch {
		throw new LedgerUnavailableError();
	}
	const report = summarise(snapshot.totals, today, span);
	const byAgent = new Map(report.byAgent.map((row) => [row.agent, row]));
	const agents = snapshot.agents
		.map((agent) => {
			const row = byAgent.get(agent.agentId);
			return {
				...agent,
				todayMicroUsd: row?.todayMicroUsd ?? 0,
				windowMicroUsd: row?.costMicroUsd ?? 0,
				calls: row?.calls ?? 0
			};
		})
		.sort(
			(a, b) =>
				b.todayMicroUsd - a.todayMicroUsd ||
				b.windowMicroUsd - a.windowMicroUsd ||
				a.name.localeCompare(b.name) ||
				a.agentId.localeCompare(b.agentId)
		);
	const combined = snapshot.agents.reduce((sum, agent) => sum + agent.dailyBudgetMicroUsd, 0);

	return {
		report,
		agents,
		budget: budgetOf(combined, report.totals.today.costMicroUsd)
	};
}
