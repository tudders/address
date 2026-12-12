import { DurableObject } from 'cloudflare:workers';

import { RollupStore, type RollupReport } from './rollup-store';

// One organisation's thinking rollup: every agent's daily totals and cap, as each agent's
// `ThinkingLedger` last reported them. Named by organisation id, created by the first report, never
// by a read: an overview opened before any agent thought stores nothing (`scale.md` rule 11). It is
// a view for the owner's overview, never consulted for a budget decision; the ledgers are the truth.
export class ThinkingRollup extends DurableObject<Env> {
	private readonly store: RollupStore;
	/** False until the first report. */
	private born = false;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		this.store = new RollupStore(ctx.storage);
		ctx.blockConcurrencyWhile(async () => {
			this.born = this.store.wake();
		});
	}

	async report(report: RollupReport) {
		if (!this.born) {
			this.store.migrate();
			this.born = true;
		}
		return this.store.report(report);
	}

	async read(fromDay: string, toDay: string) {
		return this.born ? this.store.read(fromDay, toDay) : RollupStore.empty();
	}
}
