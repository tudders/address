import { DurableObject } from 'cloudflare:workers';

import type { InboxQuery } from '../../domain/item';
import type { TurnOutcome } from '../../domain/message';
import type {
	AddressIssue,
	HomeAmendment,
	HomeArrival,
	HomeBirth,
	HomePost
} from '../../ports/agent-homes';
import type { AgentDirectory } from '../../ports/agent-directory';
import type { Interpreter } from '../../ports/interpreter';
import type { Turns } from '../../ports/turns';
import { createAgentDirectory } from '../d1/agent-directory';
import { placeholderTurns } from '../placeholder/turns';
import { AgentStore } from './agent-store';
import { deliverOutbox } from './deliver-outbox';

// One agent's private home (ADR 0004). Its SQLite database is the source of truth for everything
// that happens to and by the agent. The object is single-threaded, so receipts are ordered without
// locks, and it costs nothing while idle.
//
// The SQL lives in `AgentStore` so it runs and is tested without the Workers runtime. This class is
// the RPC surface plus the one thing only a Durable Object can do: deliver the outbox on an alarm —
// profile changes to the directory, and stored messages to `Turns` to be answered. The alarm is
// retried with backoff by the platform, re-armed on the next wake if it ever gives up, and nothing
// is removed from the outbox until it has been handed on.
export class AgentHome extends DurableObject<Env> {
	private readonly store: AgentStore;
	private readonly directory: AgentDirectory;
	/**
	 * Where messages go to be answered. Stage 2 answers "received" at once. Step 4 swaps this for a
	 * Queue producer whose consumer settles through `settle` below; nothing else changes.
	 */
	private readonly turns: Turns = placeholderTurns;
	/**
	 * The interpret seam (`ports/interpreter.ts`). Null: nothing extracts meaning yet, and arrivals
	 * wait past the watermark for free. Plugging one in also arms the alarm on every arrival.
	 */
	private readonly interpreter: Interpreter | null = null;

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

	/** Stores the message and returns at once. The answer arrives through the outbox alarm. */
	async post(post: HomePost) {
		const posted = await this.store.post(post);
		if (posted && posted !== 'conflict') await this.armDelivery();
		return posted;
	}

	async messages(after: string | null, limit: number) {
		return this.store.messages(after, limit);
	}

	/** Stores an email, webhook, or voice item and returns at once. Nothing thinks about it here. */
	async arrive(arrival: HomeArrival) {
		const arrived = this.store.arrive(arrival);
		if (arrived && !arrived.duplicate && this.interpreter) await this.armDelivery();
		return arrived;
	}

	async inbox(query: InboxQuery) {
		return this.store.inbox(query);
	}

	async item(itemId: string) {
		return this.store.item(itemId);
	}

	async hookSecret() {
		return this.store.hookSecret();
	}

	async rotateHookSecret(change: { actor: string; at: Date }) {
		return this.store.rotateHookSecret(change);
	}

	async issueAddress(issue: AddressIssue) {
		return this.store.issueAddress(issue);
	}

	async addresses(cursor: string | null, limit: number) {
		return this.store.addresses(cursor, limit);
	}

	async address(addressId: string) {
		return this.store.address(addressId);
	}

	async revokeAddress(addressId: string, change: { actor: string; at: Date }) {
		return this.store.revokeAddress(addressId, change);
	}

	/**
	 * How a turn that was answered elsewhere comes home (step 4's Queue consumer). Idempotent: a
	 * message settles once, and a repeat changes nothing.
	 */
	async settle(messageId: string, outcome: TurnOutcome) {
		return this.store.settle(messageId, outcome, new Date());
	}

	/** Delivers the outbox in order. A failure throws, and the platform retries the alarm. */
	async alarm(): Promise<void> {
		await deliverOutbox(this.store, {
			directory: this.directory,
			turns: this.turns,
			interpreter: this.interpreter,
			now: () => new Date()
		});
	}
}
