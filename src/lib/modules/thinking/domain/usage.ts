import { daysEnding } from './budget';
import type { ModelId, TokenUsage } from './model';
import type { MicroUsd } from './money';
import type { RefusalCode } from './refusal';
import type { TaskKind } from './task';

// Usage is the owner's receipt for thinking: one record per attempt, answered, failed, or refused,
// with what it cost. A refusal is recorded too, at no cost, so "why didn't it answer?" has an
// answer in the same place as "what did it spend?".

export const outcomes = ['answered', 'failed', 'refused'] as const;
export type Outcome = (typeof outcomes)[number];

/** Where a cost came from: what the host said it charged, or the catalogue's price for the tokens. */
export type CostSource = 'reported' | 'catalogue' | 'none';

export interface UsageRecord {
	readonly id: string;
	readonly organizationId: string;
	/** The id of the agent the thinking was for. */
	readonly agent: string;
	readonly task: TaskKind;
	/** Null when the call was refused before a model was chosen. */
	readonly model: ModelId | null;
	readonly host: string | null;
	readonly tokens: TokenUsage;
	readonly costMicroUsd: MicroUsd;
	readonly costSource: CostSource;
	readonly latencyMs: number;
	/** What asked for the thinking, e.g. the id of the chat message it answers. */
	readonly causeId: string | null;
	readonly outcome: Outcome;
	readonly refusal: RefusalCode | null;
	readonly at: Date;
	/**
	 * Model calls the record covers (recall R2, ledger migration 6): more than 1 for a thought of
	 * several steps on one reservation; 1 for every record before it.
	 */
	readonly calls: number;
}

/** A running total for one day, agent, model, and task. The ledger keeps these as it records. */
export interface DailyTotal {
	readonly day: string;
	/** The agent's id. */
	readonly agent: string;
	readonly model: ModelId | null;
	readonly task: TaskKind;
	readonly calls: number;
	readonly answered: number;
	readonly failed: number;
	readonly refused: number;
	readonly inputTokens: number;
	readonly outputTokens: number;
	readonly cachedInputTokens: number;
	readonly costMicroUsd: MicroUsd;
}

/** What the organisation's overview knows about one agent's budget, as the agent last reported it. */
export interface AgentBudget {
	readonly agentId: string;
	/** The agent's name as of its newest report. */
	readonly name: string;
	readonly dailyBudgetMicroUsd: MicroUsd;
	/** When the agent's ledger last reported. The overview can lag the ledger by moments. */
	readonly reportedAt: Date;
}

export interface UsageTotals {
	readonly costMicroUsd: MicroUsd;
	readonly calls: number;
	readonly answered: number;
	readonly failed: number;
	readonly refused: number;
	readonly inputTokens: number;
	readonly outputTokens: number;
	readonly cachedInputTokens: number;
}

export interface UsageReport {
	readonly today: string;
	readonly days: number;
	readonly from: string;
	readonly totals: { readonly today: UsageTotals; readonly window: UsageTotals };
	readonly byDay: readonly ({ readonly day: string } & UsageTotals)[];
	readonly byAgent: readonly ({
		readonly agent: string;
		readonly todayMicroUsd: MicroUsd;
	} & UsageTotals)[];
	readonly byModel: readonly ({
		readonly model: ModelId | null;
		readonly todayMicroUsd: MicroUsd;
	} & UsageTotals)[];
}

const empty: UsageTotals = {
	costMicroUsd: 0,
	calls: 0,
	answered: 0,
	failed: 0,
	refused: 0,
	inputTokens: 0,
	outputTokens: 0,
	cachedInputTokens: 0
};

function add(into: UsageTotals, row: UsageTotals): UsageTotals {
	return {
		costMicroUsd: into.costMicroUsd + row.costMicroUsd,
		calls: into.calls + row.calls,
		answered: into.answered + row.answered,
		failed: into.failed + row.failed,
		refused: into.refused + row.refused,
		inputTokens: into.inputTokens + row.inputTokens,
		outputTokens: into.outputTokens + row.outputTokens,
		cachedInputTokens: into.cachedInputTokens + row.cachedInputTokens
	};
}

function grouped<K>(
	rows: readonly DailyTotal[],
	key: (row: DailyTotal) => K,
	today: string
): { key: K; todayMicroUsd: MicroUsd; totals: UsageTotals }[] {
	const groups = new Map<K, { key: K; todayMicroUsd: MicroUsd; totals: UsageTotals }>();
	for (const row of rows) {
		const group = groups.get(key(row)) ?? { key: key(row), todayMicroUsd: 0, totals: empty };
		group.totals = add(group.totals, row);
		if (row.day === today) group.todayMicroUsd += row.costMicroUsd;
		groups.set(group.key, group);
	}
	return [...groups.values()].sort(
		(a, b) => b.totals.costMicroUsd - a.totals.costMicroUsd || b.totals.calls - a.totals.calls
	);
}

/** Today and the last `days` days (today included), by day, agent, and model, costliest first. */
export function summarise(totals: readonly DailyTotal[], today: string, days: number): UsageReport {
	const window = daysEnding(today, days);
	const inWindow = totals.filter((row) => row.day >= window[0] && row.day <= today);

	return {
		today,
		days,
		from: window[0],
		totals: {
			today: inWindow.filter((row) => row.day === today).reduce(add, empty),
			window: inWindow.reduce(add, empty)
		},
		byDay: window.map((day) => ({
			day,
			...inWindow.filter((row) => row.day === day).reduce(add, empty)
		})),
		byAgent: grouped(inWindow, (row) => row.agent, today).map((group) => ({
			agent: group.key,
			todayMicroUsd: group.todayMicroUsd,
			...group.totals
		})),
		byModel: grouped(
			inWindow.filter((row) => row.model !== null),
			(row) => row.model,
			today
		).map((group) => ({ model: group.key, todayMicroUsd: group.todayMicroUsd, ...group.totals }))
	};
}
