import { beforeEach, describe, expect, it } from 'vitest';

import type { DailyTotal } from '../../domain/usage';
import { memoryStorage } from './memory-storage';
import { RollupStore, rollupSchemaVersion, type RollupReport } from './rollup-store';

// The ThinkingRollup Durable Object is a thin RPC shell over RollupStore: one per organisation,
// holding what each agent's ledger last reported. Real SQL on Node's SQLite.

const total = (overrides: Partial<DailyTotal> = {}): DailyTotal => ({
	day: '2026-12-09',
	agent: 'agent-1',
	model: 'maker/fast',
	task: 'reply',
	calls: 1,
	answered: 1,
	failed: 0,
	refused: 0,
	inputTokens: 1_000,
	outputTokens: 100,
	cachedInputTokens: 0,
	costMicroUsd: 500,
	...overrides
});

const report = (overrides: Partial<RollupReport> = {}): RollupReport => ({
	organizationId: 'org-1',
	agent: { id: 'agent-1', name: 'Scout' },
	day: '2026-12-09',
	seq: 1,
	dailyBudgetMicroUsd: 1_000_000,
	rows: [total()],
	at: new Date('2026-12-09T10:00:00Z'),
	...overrides
});

let storage: ReturnType<typeof memoryStorage>;
let store: RollupStore;

beforeEach(() => {
	storage = memoryStorage();
	store = new RollupStore(storage);
	store.migrate();
	store.migrate();
});

describe('the rollup', () => {
	it('records its schema version', () => {
		expect(storage.db.prepare(`SELECT value FROM meta WHERE key = 'schema_version'`).get()).toEqual(
			{ value: rollupSchemaVersion }
		);
	});

	it("holds every agent's day and cap, readable in one go", () => {
		store.report(report());
		store.report(
			report({
				agent: { id: 'agent-2', name: 'Atlas' },
				dailyBudgetMicroUsd: 2_000_000,
				rows: [total({ agent: 'agent-2', costMicroUsd: 900, task: 'plan' })]
			})
		);
		const snapshot = store.read('2026-12-03', '2026-12-09');
		expect(snapshot.agents.map((agent) => [agent.name, agent.dailyBudgetMicroUsd])).toEqual([
			['Atlas', 2_000_000],
			['Scout', 1_000_000]
		]);
		expect(snapshot.totals.map((row) => [row.agent, row.task, row.costMicroUsd])).toEqual(
			expect.arrayContaining([
				['agent-1', 'reply', 500],
				['agent-2', 'plan', 900]
			])
		);
	});

	it("replaces an agent's day with each newer report, so a resent report never double counts", () => {
		store.report(report({ seq: 1 }));
		store.report(report({ seq: 2, rows: [total({ calls: 3, costMicroUsd: 1_500 })] }));
		store.report(report({ seq: 2, rows: [total({ calls: 3, costMicroUsd: 1_500 })] }));
		expect(store.read('2026-12-09', '2026-12-09').totals).toEqual([
			expect.objectContaining({ calls: 3, costMicroUsd: 1_500 })
		]);
	});

	it("upserts each of a day's rows in place, with no duplicate or missing (model, task) row", () => {
		store.report(report({ seq: 1, rows: [total()] }));
		store.report(
			report({
				seq: 2,
				rows: [
					total({ calls: 2, answered: 1, refused: 1, costMicroUsd: 900 }),
					total({ task: 'plan', model: null, calls: 1, costMicroUsd: 0 })
				]
			})
		);
		const later = store.report(
			report({
				seq: 3,
				rows: [
					total({ calls: 3, answered: 2, refused: 1, inputTokens: 2_000, costMicroUsd: 1_400 }),
					total({ task: 'plan', model: null, calls: 1, costMicroUsd: 0 })
				]
			})
		);
		const rows = store.read('2026-12-09', '2026-12-09').totals;
		expect(rows).toHaveLength(2);
		expect(rows).toEqual(
			expect.arrayContaining([
				{
					day: '2026-12-09',
					agent: 'agent-1',
					model: 'maker/fast',
					task: 'reply',
					calls: 3,
					answered: 2,
					failed: 0,
					refused: 1,
					inputTokens: 2_000,
					outputTokens: 100,
					cachedInputTokens: 0,
					costMicroUsd: 1_400
				},
				expect.objectContaining({ model: null, task: 'plan', calls: 1 })
			])
		);
		// Each held row is updated in place (agents stage 9), with the day's sequence and the agent:
		// 4 changes, where deleting the day and inserting it again made 6.
		expect(later).toEqual({
			taken: true,
			meter: { rowsWritten: 4, databaseSize: expect.any(Number) }
		});
	});

	it('needs no migration: a day stage 6 wrote is updated in place by the next report', () => {
		// What stage 6's delete-and-insert left for agent-1 on the day: one row per (model, task).
		const run = (query: string, ...bindings: (string | number)[]) =>
			storage.db.prepare(query).run(...bindings);
		run(`INSERT INTO owner (id, organization_id) VALUES (1, 'org-1')`);
		run(`INSERT INTO agent VALUES ('agent-1', 'Scout', 1000000, 4, 0)`);
		run(`INSERT INTO agent_day VALUES ('agent-1', '2026-12-09', 4)`);
		run(
			`INSERT INTO daily_total VALUES ('2026-12-09', 'agent-1', 'maker/fast', 'reply', 1, 1, 0, 0,
			 1000, 100, 0, 500)`
		);
		run(
			`INSERT INTO daily_total VALUES ('2026-12-09', 'agent-1', '', 'plan', 1, 0, 0, 1, 0, 0, 0, 0)`
		);
		const before = store.read('2026-12-09', '2026-12-09');

		store.report(
			report({
				seq: 5,
				rows: [
					total({ calls: 2, costMicroUsd: 800 }),
					total({ model: null, task: 'plan', answered: 0, refused: 1, costMicroUsd: 0 })
				]
			})
		);
		const after = store.read('2026-12-09', '2026-12-09');
		expect(after.agents).toEqual(
			before.agents.map((agent) => ({ ...agent, reportedAt: expect.any(Date) }))
		);
		expect(
			after.totals.map((row) => [row.model, row.task, row.calls, row.costMicroUsd]).sort()
		).toEqual([
			[null, 'plan', 1, 0],
			['maker/fast', 'reply', 2, 800]
		]);
	});

	it('ignores a report older than the one it holds', () => {
		store.report(
			report({ seq: 5, rows: [total({ costMicroUsd: 2_000 })], dailyBudgetMicroUsd: 3 })
		);
		expect(store.report(report({ seq: 4, rows: [total({ costMicroUsd: 1 })] }))).toEqual({
			taken: false,
			meter: { rowsWritten: 0, databaseSize: expect.any(Number) }
		});
		const snapshot = store.read('2026-12-09', '2026-12-09');
		expect(snapshot.totals).toEqual([expect.objectContaining({ costMicroUsd: 2_000 })]);
		expect(snapshot.agents[0].dailyBudgetMicroUsd).toBe(3);
	});

	it('keeps days apart, so a late report for yesterday lands on yesterday', () => {
		store.report(report({ day: '2026-12-10', seq: 7, rows: [total({ day: '2026-12-10' })] }));
		expect(store.report(report({ day: '2026-12-09', seq: 6 })).taken).toBe(true);
		expect(store.read('2026-12-01', '2026-12-31').totals.map((row) => row.day)).toEqual([
			'2026-12-09',
			'2026-12-10'
		]);
	});

	it("prunes the reporting agent's day marks past retention, by its key, and no other agent's", () => {
		const old = { day: '2024-01-01', rows: [total({ day: '2024-01-01' })] };
		store.report(report({ ...old, at: new Date('2024-01-01T10:00:00Z') }));
		store.report(
			report({
				...old,
				agent: { id: 'agent-2', name: 'Atlas' },
				at: new Date('2024-01-01T10:00:00Z')
			})
		);
		store.report(report({ seq: 2 }));
		const marks = storage.db
			.prepare(`SELECT agent_id, day FROM agent_day ORDER BY agent_id, day`)
			.all();
		expect(marks).toEqual([
			{ agent_id: 'agent-1', day: '2026-12-09' },
			{ agent_id: 'agent-2', day: '2024-01-01' }
		]);
	});

	it("belongs to one organisation and refuses another's reports", () => {
		store.report(report());
		expect(() => store.report(report({ organizationId: 'org-2', seq: 2 }))).toThrow(
			/another organisation/
		);
	});
});

describe('a rollup nobody reported to', () => {
	it('is not born, wakes to nothing, and asking writes nothing', () => {
		const fresh = memoryStorage();
		const rollup = new RollupStore(fresh);
		expect(rollup.wake()).toBe(false);
		expect(fresh.db.prepare(`SELECT name FROM sqlite_master`).all()).toEqual([]);
		expect(RollupStore.empty()).toEqual({ agents: [], totals: [] });
	});

	it('is born by its first migration, and wakes after', () => {
		expect(store.isBorn()).toBe(true);
		expect(store.wake()).toBe(true);
	});
});
