import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { LedgerScope } from '../../domain/agent';
import type { ModelProfile } from '../../domain/model';
import {
	reportDataPoint,
	reportMeterFor,
	sendReports,
	type ReportPoint,
	type RollupFor
} from './ledger-reports';
import { LedgerStore } from './ledger-store';
import { memoryStorage } from './memory-storage';
import { RollupStore } from './rollup-store';

// The ledger's alarm (agents stage 9): it reports changed days to the rollup, and meters what that
// wrote, which no turn's `interaction` point can see. Real SQL on Node's SQLite for both stores.

const fast: ModelProfile = {
	id: 'maker/fast',
	name: 'Fast',
	host: 'test',
	maker: 'test',
	contextWindow: 200_000,
	maxOutputTokens: 8_192,
	capabilities: [],
	pricing: { input: 1_000_000, output: 5_000_000, cachedInput: 100_000, cacheWrite: 1_000_000 }
};

const t0 = new Date('2026-12-09T10:00:00Z');
const scope: LedgerScope = { organizationId: 'org-1', agent: { id: 'agent-1', name: 'Scout' } };

let ledger: LedgerStore;
let rollup: RollupStore;
let rollupFor: RollupFor;

/** One answered thought on `day`, which marks the day for the rollup. */
function think(when: Date) {
	const reserved = ledger.reserve({
		...scope,
		task: 'reply',
		causeId: 'message-1',
		chain: [fast],
		rehearsal: true,
		settingsVersion: 0,
		cap: 1_000_000,
		inputTokens: 2_000,
		maxOutputTokens: 1_000,
		at: when
	});
	if (!reserved.ok) throw new Error('expected a reservation');
	ledger.settle(scope, {
		reservationId: reserved.id,
		outcome: 'answered',
		tokens: { inputTokens: 1_800, outputTokens: 300, cachedInputTokens: 0, cacheWriteTokens: 0 },
		costMicroUsd: 1_200,
		costSource: 'reported',
		latencyMs: 800,
		at: when
	});
}

beforeEach(() => {
	ledger = new LedgerStore(memoryStorage());
	ledger.migrate();
	rollup = new RollupStore(memoryStorage());
	rollup.migrate();
	rollupFor = () => ({ report: async (report) => rollup.report(report) });
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("the ledger's alarm", () => {
	it('has nothing to send, and nothing to meter, when no day is pending', async () => {
		expect(await sendReports(ledger, rollupFor, t0)).toBeNull();
	});

	it("sends each pending day, clears it, and counts the ledger's and the rollup's rows", async () => {
		think(t0);
		think(new Date('2026-12-08T10:00:00Z'));

		const sent = await sendReports(ledger, rollupFor, t0);

		expect(sent).toEqual({
			agentId: 'agent-1',
			outcome: 'reported',
			days: 2,
			stale: 0,
			failed: 0,
			// One `pending_report` row deleted per day (Node counts rows, not index entries).
			ledgerRowsWritten: 2,
			// The first report claims the rollup (owner) and writes agent_day, the total, and the
			// agent; the second day carries the same sequence, so the agent is not written again.
			rollupRowsWritten: 6,
			rollupBytes: expect.any(Number)
		});
		expect(ledger.hasPendingReports()).toBe(false);
		expect(rollup.read('2026-12-08', '2026-12-09').totals).toHaveLength(2);
	});

	it('keeps a day that did not reach the rollup pending, for the retry, and says so', async () => {
		think(t0);
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		const down: RollupFor = () => ({
			report: async () => {
				throw new Error('rollup unreachable');
			}
		});

		expect(await sendReports(ledger, down, t0)).toMatchObject({
			outcome: 'failed',
			days: 0,
			failed: 1,
			ledgerRowsWritten: 0,
			rollupRowsWritten: 0
		});
		expect(ledger.hasPendingReports()).toBe(true);
		expect(error).toHaveBeenCalledWith(
			'thinking: could not report to the rollup',
			expect.any(Error)
		);

		expect(await sendReports(ledger, rollupFor, t0)).toMatchObject({
			outcome: 'reported',
			days: 1
		});
	});

	it('counts a report the rollup already had as stale, and clears it', async () => {
		think(t0);
		const [first] = ledger.reports(t0);
		rollup.report({ ...first, seq: first.seq + 10 });

		expect(await sendReports(ledger, rollupFor, t0)).toMatchObject({
			days: 0,
			stale: 1,
			rollupRowsWritten: 0
		});
		expect(ledger.hasPendingReports()).toBe(false);
	});
});

describe('the report meter', () => {
	const point: ReportPoint = {
		agentId: 'agent-1',
		outcome: 'reported',
		days: 1,
		stale: 0,
		failed: 0,
		ledgerRowsWritten: 1,
		rollupRowsWritten: 3,
		alarmsSet: 1,
		rollupBytes: 16_384
	};

	it('is a `report` row in the meters dataset, indexed by agent, with only enums and counts', () => {
		expect(reportDataPoint(point)).toEqual({
			indexes: ['agent-1'],
			blobs: ['report', 'reported'],
			doubles: [1, 3, 1, 1, 0, 0, 16_384]
		});
	});

	it('writes to the dataset, and prints a meter line outside production', () => {
		const dataset = { writeDataPoint: vi.fn() } satisfies AnalyticsEngineDataset;
		const info = vi.spyOn(console, 'info').mockImplementation(() => {});

		reportMeterFor({ METRICS: dataset, APP_ENV: 'production' })(point);
		expect(dataset.writeDataPoint).toHaveBeenCalledWith(reportDataPoint(point));
		expect(info).not.toHaveBeenCalled();

		reportMeterFor({ APP_ENV: 'preview' })(point);
		expect(info).toHaveBeenCalledWith('meter', JSON.stringify({ stream: 'report', ...point }));
	});

	it('never fails the report it measures', () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		const broken = {
			writeDataPoint: () => {
				throw new Error('dataset down');
			}
		} satisfies AnalyticsEngineDataset;
		expect(() => reportMeterFor({ METRICS: broken, APP_ENV: 'production' })(point)).not.toThrow();
		expect(error).toHaveBeenCalled();
	});
});
