import { DurableObject } from 'cloudflare:workers';

import type { HomeOwner } from '../../domain/agent';
import type { ActionOutcome } from '../../domain/action';
import type { ApprovalDecision, ApprovalStatus } from '../../domain/approval';
import type { InboxQuery } from '../../domain/item';
import type { ResolvedProposal } from '../../domain/proposal';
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
import { queueTurns, type TurnMessage } from './queue-turns';

/**
 * Why an owner-scoped call was not answered. Errors lose their class crossing RPC, so the home
 * answers with a value: `not_found` (never born, or another organisation's), or `unowned` (born
 * before stage 4; the caller adopts it from the directory and asks again).
 */
export type HomeRefusal = 'not_found' | 'unowned';

// One agent's private home (ADR 0004). Its SQLite database is the source of truth for everything
// that happens to and by the agent. The object is single-threaded, so receipts are ordered without
// locks, and it costs nothing while idle.
//
// The SQL lives in `AgentStore` so it runs and is tested without the Workers runtime. This class is
// the RPC surface plus the one thing only a Durable Object can do: deliver on an alarm — profile
// changes to the directory and granted actions from the outbox, and stored messages to `Turns` by
// the turn watermark (stage 9). The alarm is retried with backoff by the platform, re-armed on the
// next wake if it ever gives up, and nothing is forgotten until it has been handed on.
export class AgentHome extends DurableObject<Env> {
	private readonly store: AgentStore;
	private readonly directory: AgentDirectory;
	/**
	 * Where messages go to be answered: the turns Queue, whose consumer settles through the RPCs
	 * below (stage 6). Under `bun run dev` the home runs in a separate runtime Worker with no Queue
	 * bound, and the placeholder answers "received" (plan decision 12).
	 */
	private readonly turns: Turns;
	/**
	 * The interpret seam (`ports/interpreter.ts`). Null: nothing extracts meaning yet, and arrivals
	 * wait past the watermark for free. Plugging one in also arms the alarm on every arrival.
	 */
	private readonly interpreter: Interpreter | null = null;
	/** False until birth. An unborn home answers every call from nothing and writes nothing. */
	private born = false;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		this.store = new AgentStore(ctx.storage);
		this.directory = createAgentDirectory(env.DB);
		const queue = (env as Partial<Env>).TURNS as Queue<TurnMessage> | undefined;
		this.turns = queue ? queueTurns(queue) : placeholderTurns;
		ctx.blockConcurrencyWhile(async () => {
			this.born = this.store.wake();
			// An outbox left behind by a delivery that exhausted its retries, or a message the turn
			// watermark has not yet handed on (stage 9), is picked up again here.
			if (this.born && (this.store.pending(1).length > 0 || this.store.turnWaiting())) {
				await this.armDelivery();
			}
		});
	}

	private async armDelivery(): Promise<void> {
		if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now());
	}

	/** Null when the caller's organisation owns this home; otherwise why not. */
	private refusal(organizationId: string): HomeRefusal | null {
		if (!this.born) return 'not_found';
		const owner = this.store.owner();
		if (owner === null) return 'not_found';
		if (owner === 'unowned') return 'unowned';
		return owner.organizationId === organizationId ? null : 'not_found';
	}

	async birth(birth: HomeBirth) {
		const receipt = await this.store.birth(birth);
		this.born = true;
		return receipt;
	}

	/** Records the owner of a home born before stage 4. Changes nothing in a home that has one. */
	async adopt(owner: HomeOwner) {
		if (!this.born) return null;
		return this.store.adopt(owner, new Date());
	}

	async profile(organizationId: string) {
		return this.refusal(organizationId) ?? this.store.profile() ?? 'not_found';
	}

	async amend(organizationId: string, change: HomeAmendment) {
		const refused = this.refusal(organizationId);
		if (refused) return refused;
		const amended = await this.store.amend(change);
		if (amended) await this.armDelivery();
		return amended ?? 'not_found';
	}

	async trail(organizationId: string, cursor: string | null, limit: number) {
		return this.refusal(organizationId) ?? this.store.trail(cursor, limit);
	}

	/** Stores the message and returns at once. The alarm hands it on; the answer comes later. */
	async post(organizationId: string, post: HomePost) {
		const refused = this.refusal(organizationId);
		if (refused) return refused;
		const posted = await this.store.post(post);
		if (posted && posted !== 'conflict') await this.armDelivery();
		return posted ?? 'not_found';
	}

	async messages(organizationId: string, after: string | null, limit: number) {
		return this.refusal(organizationId) ?? this.store.messages(after, limit);
	}

	/** Stores an email, webhook, or voice item and returns at once. Nothing thinks about it here. */
	async arrive(arrival: HomeArrival) {
		if (!this.born) return 'not_found' as const;
		const arrived = await this.store.arrive(arrival);
		if (arrived && !arrived.duplicate && this.interpreter) await this.armDelivery();
		return arrived ?? ('not_found' as const);
	}

	async inbox(organizationId: string, query: InboxQuery) {
		return this.refusal(organizationId) ?? this.store.inbox(query);
	}

	async item(organizationId: string, itemId: string) {
		return this.refusal(organizationId) ?? this.store.item(itemId);
	}

	async hookSecret(organizationId: string) {
		return this.refusal(organizationId) ?? this.store.hookSecret();
	}

	/** The webhook secret, for checking a delivery addressed to this agent. */
	async signingSecret() {
		if (!this.born || !this.store.profile()) return 'not_found' as const;
		return this.store.hookSecret();
	}

	async rotateHookSecret(organizationId: string, change: { actor: string; at: Date }) {
		return (
			this.refusal(organizationId) ?? (await this.store.rotateHookSecret(change)) ?? 'not_found'
		);
	}

	async issueAddress(organizationId: string, issue: AddressIssue) {
		return this.refusal(organizationId) ?? (await this.store.issueAddress(issue)) ?? 'not_found';
	}

	async addresses(organizationId: string, cursor: string | null, limit: number) {
		return this.refusal(organizationId) ?? this.store.addresses(cursor, limit);
	}

	/**
	 * For mail to one of this agent's addresses: the address, who owns the home, and, when `seen`
	 * names a message, the arrival it already made. One call decides whether to read the rest.
	 */
	async admission(addressId: string, seen?: { author: string; externalId: string }) {
		if (!this.born) return null;
		const owner = this.store.owner();
		if (owner === null) return null;
		if (owner === 'unowned') return 'unowned' as const;
		const address = this.store.address(addressId);
		if (!address) return null;
		const earlier = seen ? await this.store.arrivedAs(seen.externalId, seen.author) : null;
		return { address, organizationId: owner.organizationId, earlier };
	}

	async revokeAddress(
		organizationId: string,
		addressId: string,
		change: { actor: string; at: Date }
	) {
		return this.refusal(organizationId) ?? (await this.store.revokeAddress(addressId, change));
	}

	/**
	 * How a turn answered by the consumer comes home: a plain reply, a refusal, or a failure.
	 * Idempotent: a message settles once, and a repeat changes nothing.
	 */
	async settle(messageId: string, outcome: TurnOutcome) {
		if (!this.born) return null;
		return this.store.settle(messageId, outcome, new Date());
	}

	// The turn RPCs (agents stage 6). Internal: called by the turns consumer with the agent id it
	// read off the Queue, never by an owner. Each is one read, or one transaction.

	/** What a turn reads, and whether it is tainted. Null: settled, unknown, or nothing to answer. */
	async turnContext(messageId: string, attempt?: number) {
		if (!this.born) return null;
		return this.store.turnContext(messageId, attempt);
	}

	/** A granted action, its approval, and the agent, for the consumer to run. */
	async actionContext(actionId: string) {
		if (!this.born) return null;
		return this.store.actionContext(actionId);
	}

	/** Records a turn's proposed action before anything is dispatched (ADR 0005 rule 5b). */
	async propose(messageId: string, proposals: readonly ResolvedProposal[], tainted: boolean) {
		if (!this.born) return null;
		return this.store.propose(messageId, proposals, tainted, new Date());
	}

	/** Records what became of a dispatched action, once, with its receipt and the agent's reply. */
	async complete(actionId: string, outcome: ActionOutcome, say: string) {
		if (!this.born) return null;
		return this.store.complete(actionId, outcome, say, new Date());
	}

	/** What the birth recorded, for a birth that threw after the home may have committed. */
	async birthOf() {
		if (!this.born) return null;
		return this.store.birthRecord();
	}

	async approvals(
		organizationId: string,
		status: ApprovalStatus | null,
		cursor: string | null,
		limit: number
	) {
		return this.refusal(organizationId) ?? this.store.approvals(status, cursor, limit);
	}

	/** An admin's grant or revoke. A grant queues the action for the consumer. */
	async resolveApproval(
		organizationId: string,
		approvalId: string,
		change: { decision: ApprovalDecision; actor: `user:${string}`; at: Date }
	) {
		const refused = this.refusal(organizationId);
		if (refused) return refused;
		const resolved = this.store.resolveApproval(approvalId, change);
		if (resolved && resolved !== 'conflict' && change.decision === 'grant') {
			await this.armDelivery();
		}
		return resolved;
	}

	/** Delivers the outbox in order. A failure throws, and the platform retries the alarm. */
	async alarm(): Promise<void> {
		if (!this.born) return;
		await deliverOutbox(this.store, {
			directory: this.directory,
			turns: this.turns,
			interpreter: this.interpreter,
			now: () => new Date()
		});
	}
}
