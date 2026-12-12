import type { AgentRef } from '../../domain/agent';
import { dayOf } from '../../domain/budget';
import type { MicroUsd } from '../../domain/money';
import type { AgentBudget, DailyTotal } from '../../domain/usage';
import type { RollupSnapshot } from '../../ports/usage-rollup';
import { countingWrites, dayMs, migrate, type SqlStorage, type StoreMeter } from './sql';

// The SQL inside one organisation's thinking rollup. `ThinkingRollup` (the Durable Object) is a thin
// RPC shell over this.
//
// Each agent's ledger is the truth for that agent. A ledger reports a whole day at a time (the
// agent's totals for that day, and its cap), and a report replaces what the rollup held for that
// agent and day, row by row. So a report can be sent again, or arrive late, without double
// counting: a report older than the one already held (by its sequence number) is ignored.

/** One agent's totals for one day, as its ledger reports them to the organisation's rollup. */
export interface RollupReport {
	readonly organizationId: string;
	readonly agent: AgentRef;
	readonly day: string;
	/** Increases with every change the ledger makes; a lower one than the rollup holds is stale. */
	readonly seq: number;
	readonly dailyBudgetMicroUsd: MicroUsd;
	readonly rows: readonly DailyTotal[];
	readonly at: Date;
}

const migrations: readonly (readonly string[])[] = [
	[
		`CREATE TABLE owner (
			id INTEGER PRIMARY KEY CHECK (id = 1),
			organization_id TEXT NOT NULL
		)`,
		`CREATE TABLE agent (
			agent_id TEXT PRIMARY KEY,
			handle TEXT NOT NULL,
			daily_budget INTEGER NOT NULL,
			seq INTEGER NOT NULL,
			reported_at INTEGER NOT NULL
		)`,
		`CREATE TABLE agent_day (
			agent_id TEXT NOT NULL,
			day TEXT NOT NULL,
			seq INTEGER NOT NULL,
			PRIMARY KEY (agent_id, day)
		)`,
		`CREATE TABLE daily_total (
			day TEXT NOT NULL,
			agent_id TEXT NOT NULL,
			handle TEXT NOT NULL,
			model TEXT NOT NULL,
			task TEXT NOT NULL,
			calls INTEGER NOT NULL,
			answered INTEGER NOT NULL,
			failed INTEGER NOT NULL,
			refused INTEGER NOT NULL,
			input_tokens INTEGER NOT NULL,
			output_tokens INTEGER NOT NULL,
			cached_input_tokens INTEGER NOT NULL,
			cost INTEGER NOT NULL,
			PRIMARY KEY (day, agent_id, model, task)
		)`
	],
	[
		// ADR 0007: an agent is its id, and its name is a label. Totals are keyed by id alone.
		`ALTER TABLE agent RENAME COLUMN handle TO name`,
		`ALTER TABLE daily_total DROP COLUMN handle`
	]
];

/**
 * What the rollup made of a report: whether it took it (false when it was older than what it
 * holds), and the rows it wrote, so the ledger's alarm can meter them (agents stage 9).
 */
export interface RollupTaken {
	readonly taken: boolean;
	readonly meter: StoreMeter;
}

export const rollupSchemaVersion = migrations.length;
/** As long as the agents' ledgers keep their totals. */
export const rollupRetentionDays = 400;

type TotalRow = {
	day: string;
	agent_id: string;
	model: string;
	task: string;
	calls: number;
	answered: number;
	failed: number;
	refused: number;
	input_tokens: number;
	output_tokens: number;
	cached_input_tokens: number;
	cost: number;
};

export class RollupStore {
	private readonly storage: SqlStorage;
	/** Counts the rows each report writes, for the ledger's `report` meter (agents stage 9). */
	private readonly writes: ReturnType<typeof countingWrites>;

	constructor(storage: SqlStorage) {
		this.writes = countingWrites(storage);
		this.storage = this.writes.storage;
	}

	migrate(): void {
		migrate(this.storage, migrations);
	}

	/** Whether any ledger ever reported here. Reads only the schema (`scale.md` rule 11). */
	isBorn(): boolean {
		return (
			this.storage.sql
				.exec<{ name: string }>(
					`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta' LIMIT 1`
				)
				.toArray().length > 0
		);
	}

	/** Brings a rollup that exists up to date and says whether it exists. Never creates one. */
	wake(): boolean {
		if (!this.isBorn()) return false;
		this.migrate();
		return true;
	}

	/** What a rollup nobody reported to answers: nothing, with nothing stored. */
	static empty(): RollupSnapshot {
		return { agents: [], totals: [] };
	}

	/** A rollup belongs to one organisation, fixed by its first report. */
	private claim(organizationId: string): void {
		const sql = this.storage.sql;
		const owner = sql
			.exec<{ organization_id: string }>('SELECT organization_id FROM owner WHERE id = 1')
			.toArray()[0];
		if (!owner) {
			sql.exec('INSERT INTO owner (id, organization_id) VALUES (1, ?)', organizationId);
		} else if (owner.organization_id !== organizationId) {
			throw new Error('This rollup belongs to another organisation.');
		}
	}

	/** Takes one agent's day, unless it is older than what is already held. Answers what it wrote. */
	report(report: RollupReport): RollupTaken {
		const { result, meter } = this.writes.measure(() => this.reportOnce(report));
		return { taken: result, meter };
	}

	private reportOnce(report: RollupReport): boolean {
		return this.storage.transactionSync(() => {
			this.claim(report.organizationId);
			const sql = this.storage.sql;
			const held = sql
				.exec<{ seq: number }>(
					'SELECT seq FROM agent_day WHERE agent_id = ? AND day = ?',
					report.agent.id,
					report.day
				)
				.toArray()[0];
			if (held && held.seq >= report.seq) return false;

			sql.exec(
				`INSERT INTO agent_day (agent_id, day, seq) VALUES (?, ?, ?)
				 ON CONFLICT (agent_id, day) DO UPDATE SET seq = excluded.seq`,
				report.agent.id,
				report.day,
				report.seq
			);
			// Each row is upserted in place (agents stage 9): 1 row written for a row already held,
			// where deleting the day and inserting it again wrote 3. A report carries the agent's whole
			// day, so its values replace the held ones, never add to them. That equals replacing the
			// day, because a day's `(model, task)` rows only ever gain members while it is retained.
			for (const row of report.rows) {
				sql.exec(
					`INSERT INTO daily_total (day, agent_id, model, task, calls, answered, failed,
						refused, input_tokens, output_tokens, cached_input_tokens, cost)
					 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
					 ON CONFLICT (day, agent_id, model, task) DO UPDATE SET
						calls = excluded.calls, answered = excluded.answered, failed = excluded.failed,
						refused = excluded.refused, input_tokens = excluded.input_tokens,
						output_tokens = excluded.output_tokens,
						cached_input_tokens = excluded.cached_input_tokens, cost = excluded.cost`,
					report.day,
					report.agent.id,
					row.model ?? '',
					row.task,
					row.calls,
					row.answered,
					row.failed,
					row.refused,
					row.inputTokens,
					row.outputTokens,
					row.cachedInputTokens,
					row.costMicroUsd
				);
			}
			// The agent's cap and name as of its newest report.
			sql.exec(
				`INSERT INTO agent (agent_id, name, daily_budget, seq, reported_at) VALUES (?, ?, ?, ?, ?)
				 ON CONFLICT (agent_id) DO UPDATE SET name = excluded.name,
					daily_budget = excluded.daily_budget, seq = excluded.seq,
					reported_at = excluded.reported_at
				 WHERE excluded.seq > agent.seq`,
				report.agent.id,
				report.agent.name,
				report.dailyBudgetMicroUsd,
				report.seq,
				report.at.getTime()
			);
			this.prune(report.agent.id, report.at.getTime());
			return true;
		});
	}

	/**
	 * Small, bounded clean-up on each report, so no sweep is ever needed. `agent_day` is pruned for
	 * the reporting agent only, by its primary key: every agent prunes its own days when it reports,
	 * and a day-wide prune walked the whole table, whose key starts with the agent (scan-budget.md,
	 * fix 10). An agent that stops reporting keeps its last few day marks, which nothing reads.
	 */
	private prune(agentId: string, at: number): void {
		const sql = this.storage.sql;
		const cutoff = dayOf(new Date(at - rollupRetentionDays * dayMs));
		sql.exec(
			`DELETE FROM daily_total WHERE rowid IN
			 (SELECT rowid FROM daily_total WHERE day < ? ORDER BY day LIMIT 100)`,
			cutoff
		);
		sql.exec(
			`DELETE FROM agent_day WHERE rowid IN
			 (SELECT rowid FROM agent_day WHERE agent_id = ? AND day < ? ORDER BY day LIMIT 100)`,
			agentId,
			cutoff
		);
	}

	read(fromDay: string, toDay: string): RollupSnapshot {
		const sql = this.storage.sql;
		const agents: AgentBudget[] = sql
			.exec<{ agent_id: string; name: string; daily_budget: number; reported_at: number }>(
				'SELECT agent_id, name, daily_budget, reported_at FROM agent ORDER BY name, agent_id'
			)
			.toArray()
			.map((row) => ({
				agentId: row.agent_id,
				name: row.name,
				dailyBudgetMicroUsd: row.daily_budget,
				reportedAt: new Date(row.reported_at)
			}));
		const totals: DailyTotal[] = sql
			.exec<TotalRow>(
				`SELECT day, agent_id, model, task, calls, answered, failed, refused, input_tokens,
					output_tokens, cached_input_tokens, cost
				 FROM daily_total WHERE day >= ? AND day <= ? ORDER BY day`,
				fromDay,
				toDay
			)
			.toArray()
			.map((row) => ({
				day: row.day,
				agent: row.agent_id,
				model: row.model || null,
				task: row.task,
				calls: row.calls,
				answered: row.answered,
				failed: row.failed,
				refused: row.refused,
				inputTokens: row.input_tokens,
				outputTokens: row.output_tokens,
				cachedInputTokens: row.cached_input_tokens,
				costMicroUsd: row.cost
			}));
		return { agents, totals };
	}
}
