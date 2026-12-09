import { DurableObject } from 'cloudflare:workers';

import { RollupStore, type RollupReport } from './rollup-store';

// One organisation's thinking rollup: every agent's daily totals and cap, as each agent's
// `ThinkingLedger` last reported them. Named by organisation id, created by the first report. It is
// a view for the owner's overview, never consulted for a budget decision; the ledgers are the truth.
export class ThinkingRollup extends DurableObject<Env> {
	private readonly store: RollupStore;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		this.store = new RollupStore(ctx.storage);
		ctx.blockConcurrencyWhile(async () => this.store.migrate());
	}

	async report(report: RollupReport) {
		return this.store.report(report);
	}

	async read(fromDay: string, toDay: string) {
		return this.store.read(fromDay, toDay);
	}
}
