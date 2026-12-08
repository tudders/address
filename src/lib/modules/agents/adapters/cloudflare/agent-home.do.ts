import { DurableObject } from 'cloudflare:workers';

import type { HomeAmendment, HomeBirth } from '../../ports/agent-homes';
import type { AgentDirectory } from '../../ports/agent-directory';
import { createAgentDirectory } from '../d1/agent-directory';
import { AgentStore } from './agent-store';

// One agent's private home (ADR 0004). Its SQLite database is the source of truth for everything
// that happens to and by the agent. The object is single-threaded, so receipts are ordered without
// locks, and it costs nothing while idle.
//
// The SQL lives in `AgentStore` so it runs and is tested without the Workers runtime. This class is
// the RPC surface plus the one thing only a Durable Object can do: deliver the outbox to the
// directory on an alarm. The alarm is retried with backoff by the platform, re-armed on the next
// wake if it ever gives up, and nothing is removed from the outbox until the directory accepts it.
export class AgentHome extends DurableObject<Env> {
	private readonly store: AgentStore;
	private readonly directory: AgentDirectory;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		this.store = new AgentStore(ctx.storage);
		this.directory = createAgentDirectory(env.DB);
		ctx.blockConcurrencyWhile(async () => {
			this.store.migrate();
			// An outbox left behind by a delivery that exhausted its retries is picked up again here.
			if (this.store.pending(1).length > 0) await this.armDelivery();
		});
	}

	private async armDelivery(): Promise<void> {
		if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now());
	}

	async birth(birth: HomeBirth) {
		return this.store.birth(birth);
	}

	async profile() {
		return this.store.profile();
	}

	async amend(change: HomeAmendment) {
		const amended = await this.store.amend(change);
		if (amended) await this.armDelivery();
		return amended;
	}

	async trail(cursor: string | null, limit: number) {
		return this.store.trail(cursor, limit);
	}

	/** Delivers pending projections in order. A failure throws, and the platform retries the alarm. */
	async alarm(): Promise<void> {
		for (;;) {
			const batch = this.store.pending();
			if (batch.length === 0) return;
			for (const item of batch) {
				await this.directory.project(item.projection);
				this.store.delivered(item.id);
			}
		}
	}
}
