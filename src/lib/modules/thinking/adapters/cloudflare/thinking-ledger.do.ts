import { DurableObject } from 'cloudflare:workers';

import type { LedgerScope } from '../../domain/agent';
import type { SettingsChange } from '../../ports/settings-store';
import type { ReservationRequest, Settlement } from '../../ports/usage-ledger';
import { LedgerStore } from './ledger-store';

/** Changes are reported to the organisation's rollup this long after the first, batched. */
const reportDelayMs = 2_000;
/** After a failed report, try again this much later. */
const reportRetryMs = 60_000;

// One agent's thinking ledger: its routing settings and budget, every model call it paid for, and
// the running daily totals its budget is checked against. Named by the agent's id, created on first
// use, and the only truth about the agent's thinking.
//
// The SQL lives in `LedgerStore` so it runs and is tested without the Workers runtime. This class is
// the RPC surface plus one job: a moment after its totals change, it reports the changed days to its
// organisation's `ThinkingRollup`, so the owner's overview is one read. Reporting is best effort and
// retried by alarm; the ledger never waits on it, and never on a model: a call reserves, returns,
// and settles later, so the object is busy for milliseconds per thought.
export class ThinkingLedger extends DurableObject<Env> {
	private readonly store: LedgerStore;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		this.store = new LedgerStore(ctx.storage);
		ctx.blockConcurrencyWhile(async () => this.store.migrate());
	}

	private async reportSoon(): Promise<void> {
		if ((await this.ctx.storage.getAlarm()) === null) {
			await this.ctx.storage.setAlarm(Date.now() + reportDelayMs);
		}
	}

	async settings(scope: LedgerScope) {
		return this.store.settings(scope);
	}

	async saveSettings(scope: LedgerScope, change: SettingsChange) {
		const saved = this.store.saveSettings(scope, change);
		await this.reportSoon();
		return saved;
	}

	async reserve(request: ReservationRequest) {
		const reservation = this.store.reserve(request);
		// A refusal is recorded as usage, so it changes the day's totals.
		if (!reservation.ok) await this.reportSoon();
		return reservation;
	}

	async settle(scope: LedgerScope, settlement: Settlement) {
		const usage = this.store.settle(scope, settlement);
		await this.reportSoon();
		return usage;
	}

	async totals(scope: LedgerScope, fromDay: string, toDay: string) {
		return this.store.totals(scope, fromDay, toDay);
	}

	async recent(scope: LedgerScope, limit: number) {
		return this.store.recent(scope, limit);
	}

	async alarm(): Promise<void> {
		let failed = false;
		for (const report of this.store.reports(new Date())) {
			try {
				const rollup = this.env.THINKING_ROLLUP;
				await rollup.get(rollup.idFromName(report.organizationId)).report(report);
				this.store.reported(report.day, report.seq);
			} catch (cause) {
				failed = true;
				console.error('thinking: could not report to the rollup', cause);
			}
		}
		if (failed) await this.ctx.storage.setAlarm(Date.now() + reportRetryMs);
		else if (this.store.hasPendingReports()) await this.reportSoon();
	}
}
