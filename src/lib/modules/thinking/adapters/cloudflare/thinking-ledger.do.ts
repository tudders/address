import { DurableObject } from 'cloudflare:workers';

import type { LedgerScope } from '../../domain/agent';
import type { AgentKey } from '../../domain/routing';
import type { SettingsChange } from '../../ports/settings-store';
import type { ExtendRequest, ReservationRequest, Settlement } from '../../ports/usage-ledger';
import { durableObject } from '$lib/platform/cloudflare/durable-objects';
import { reportMeterFor, sendReports, type ReportPoint } from './ledger-reports';
import { LedgerStore } from './ledger-store';

/** Changes are reported to the organisation's rollup this long after the first, batched. */
const reportDelayMs = 2_000;
/** After a failed report, try again this much later. */
const reportRetryMs = 60_000;

// One agent's thinking ledger: its routing settings and budget, every model call it paid for, and
// the running daily totals its budget is checked against. Named by the agent's id, created by its
// first write (never by a read: opening the thinking page of an agent that never thought stores
// nothing), and the only truth about the agent's thinking.
//
// The SQL lives in `LedgerStore` so it runs and is tested without the Workers runtime. This class is
// the RPC surface plus one job: a moment after its totals change, it reports the changed days to its
// organisation's `ThinkingRollup`, so the owner's overview is one read. Reporting is best effort and
// retried by alarm; the ledger never waits on it, and never on a model: a call reserves, returns,
// and settles later, so the object is busy for milliseconds per thought. Each alarm run meters what
// the reporting wrote, alarms included (`ledger-reports.ts`, agents stage 9).
export class ThinkingLedger extends DurableObject<Env> {
	private readonly store: LedgerStore;
	/** False until the first write. An unwritten ledger answers defaults and stores nothing. */
	private born = false;
	/**
	 * `setAlarm` calls not yet in a `report` point. Held in memory: an eviction between setting an
	 * alarm and its run loses the count from the meter, never anything else.
	 */
	private alarmsSet = 0;
	private readonly meter: (point: ReportPoint) => void;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		this.store = new LedgerStore(ctx.storage);
		this.meter = reportMeterFor(env);
		ctx.blockConcurrencyWhile(async () => {
			this.born = this.store.wake();
		});
	}

	/** Every write starts here: the first one creates the schema. */
	private written(): LedgerStore {
		if (!this.born) {
			this.store.migrate();
			this.born = true;
		}
		return this.store;
	}

	/** Each `setAlarm` is billed as a row written, so each is counted for the meter. */
	private async setAlarm(at: number): Promise<void> {
		await this.ctx.storage.setAlarm(at);
		this.alarmsSet += 1;
	}

	private async reportSoon(): Promise<void> {
		if ((await this.ctx.storage.getAlarm()) === null) {
			await this.setAlarm(Date.now() + reportDelayMs);
		}
	}

	async settings(scope: LedgerScope) {
		return this.born ? this.store.settings(scope) : LedgerStore.unbornSettings();
	}

	/** The sealed key, for reading its model list. A never-written ledger has none. */
	async key(scope: LedgerScope) {
		return this.born ? this.store.key(scope) : null;
	}

	async saveSettings(scope: LedgerScope, change: SettingsChange) {
		const saved = this.written().saveSettings(scope, change);
		await this.reportSoon();
		return saved;
	}

	async reserve(request: ReservationRequest) {
		const reservation = this.written().reserve(request);
		// A refusal is recorded as usage, so it changes the day's totals.
		if (!reservation.ok) await this.reportSoon();
		return reservation;
	}

	/**
	 * One more call on an open reservation (recall R2). It changes no day's totals (a refusal is not
	 * recorded), so there is nothing to report.
	 */
	async extend(request: ExtendRequest) {
		return this.written().extend(request);
	}

	async settle(scope: LedgerScope, settlement: Settlement) {
		const usage = this.written().settle(scope, settlement);
		await this.reportSoon();
		return usage;
	}

	/** A never-written ledger has no key to change, and stays unwritten. */
	async rekey(scope: LedgerScope, connectionId: string, key: AgentKey | null) {
		if (!this.born) return false;
		return this.store.rekey(scope, connectionId, key, new Date());
	}

	async totals(scope: LedgerScope, fromDay: string, toDay: string) {
		return this.born ? this.store.totals(scope, fromDay, toDay) : [];
	}

	async recent(scope: LedgerScope, limit: number) {
		return this.born ? this.store.recent(scope, limit) : [];
	}

	async alarm(): Promise<void> {
		if (!this.born) return;
		const rollup = this.env.THINKING_ROLLUP;
		const sent = await sendReports(
			this.store,
			(organizationId) => durableObject(rollup, organizationId),
			new Date()
		);
		if (sent && sent.failed > 0) await this.setAlarm(Date.now() + reportRetryMs);
		else if (this.store.hasPendingReports()) await this.reportSoon();
		if (sent) {
			this.meter({ ...sent, alarmsSet: this.alarmsSet });
			this.alarmsSet = 0;
		}
	}
}
