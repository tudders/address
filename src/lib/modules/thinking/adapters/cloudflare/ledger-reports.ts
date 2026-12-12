import type { LedgerStore } from './ledger-store';
import type { RollupReport, RollupTaken } from './rollup-store';

// The ledger's alarm, and its meter (agents stage 9).
//
// A moment after its totals change, a ledger reports the changed days to its organisation's rollup.
// Those writes happen after the turn that caused them, so the turn's `interaction` point
// (`src/lib/composition/meters.ts`) never sees them: the ledger's `pending_report` cleanup, the
// rollup's report, and the alarms themselves (each `setAlarm` is billed as one row written on a
// SQLite-backed object). Each alarm run that reports writes one `report` point to the same Analytics
// Engine dataset, so every billed row of a turn is metered somewhere. They are kept out of the
// `interaction` point, so its numbers stay comparable with stage 6.
//
// Telemetry is fire-and-forget, as in `meters.ts`: nothing is stored for it, and a meter that cannot
// write never fails the report it measures.

/** One per ledger alarm run that had something to report. `index1` is the agent id. */
export interface ReportPoint {
	readonly agentId: string;
	/** `failed` when any report did not reach the rollup; the alarm retries it. */
	readonly outcome: 'reported' | 'failed';
	/** Days the rollup took. */
	readonly days: number;
	/** Days the rollup ignored, because it held a newer report. */
	readonly stale: number;
	/** Days that did not reach the rollup. */
	readonly failed: number;
	/** The ledger's `pending_report` cleanup. */
	readonly ledgerRowsWritten: number;
	/** The rollup's rows for the reports it took or ignored. */
	readonly rollupRowsWritten: number;
	/** `setAlarm` calls since the last point, this run's own re-arm included. Each is one row. */
	readonly alarmsSet: number;
	readonly rollupBytes: number;
}

/** The rollup as the alarm reaches it: one Durable Object request per report. */
export type RollupFor = (organizationId: string) => {
	report(report: RollupReport): Promise<RollupTaken>;
};

/** Everything in a `ReportPoint` but the alarms, which only the Durable Object counts. */
export type ReportsSent = Omit<ReportPoint, 'alarmsSet'>;

/**
 * Sends each pending day to the rollup and clears the ones it took. Answers what was sent and
 * written, or null when nothing was pending. A failed report stays pending, for the retry.
 */
export async function sendReports(
	store: LedgerStore,
	rollupFor: RollupFor,
	at: Date
): Promise<ReportsSent | null> {
	const reports = store.reports(at);
	if (reports.length === 0) return null;
	let days = 0;
	let stale = 0;
	let failed = 0;
	let ledgerRowsWritten = 0;
	let rollupRowsWritten = 0;
	let rollupBytes = 0;
	for (const report of reports) {
		try {
			const taken = await rollupFor(report.organizationId).report(report);
			// A rollup still on stage 6 code answers a bare boolean, with no meter.
			if (taken.meter) {
				rollupRowsWritten += taken.meter.rowsWritten;
				rollupBytes = taken.meter.databaseSize;
			}
			if (taken.taken === false) stale += 1;
			else days += 1;
			ledgerRowsWritten += store.reported(report.day, report.seq);
		} catch (cause) {
			failed += 1;
			console.error('thinking: could not report to the rollup', cause);
		}
	}
	return {
		agentId: reports[0].agent.id,
		outcome: failed > 0 ? 'failed' : 'reported',
		days,
		stale,
		failed,
		ledgerRowsWritten,
		rollupRowsWritten,
		rollupBytes
	};
}

/** The Analytics Engine row for a point. Blob 1 names the stream, as `meters.ts`'s do. */
export function reportDataPoint(point: ReportPoint): AnalyticsEngineDataPoint {
	return {
		indexes: [point.agentId],
		blobs: ['report', point.outcome],
		doubles: [
			point.ledgerRowsWritten,
			point.rollupRowsWritten,
			point.alarmsSet,
			point.days,
			point.stale,
			point.failed,
			point.rollupBytes
		]
	};
}

/** The parts of `Env` the meter reads. `METRICS` is absent under `bun run dev` and in tests. */
export interface ReportMeterEnv {
	readonly METRICS?: AnalyticsEngineDataset;
	readonly APP_ENV?: string;
}

/** Writes a `report` point; outside production also prints it as one `meter` log line. */
export function reportMeterFor(env: ReportMeterEnv): (point: ReportPoint) => void {
	const dataset = env.METRICS;
	const log = env.APP_ENV !== 'production';
	return (point) => {
		if (log) console.info('meter', JSON.stringify({ stream: 'report', ...point }));
		if (!dataset) return;
		try {
			dataset.writeDataPoint(reportDataPoint(point));
		} catch (cause) {
			// Never fail a report over its telemetry.
			console.error('thinking: could not write a report point', cause);
		}
	};
}
