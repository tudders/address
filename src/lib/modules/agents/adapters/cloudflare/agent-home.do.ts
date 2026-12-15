import { DurableObject } from 'cloudflare:workers';

import type { HomeOwner } from '../../domain/agent';
import type { ActionOutcome } from '../../domain/action';
import type { ApprovalDecision, ApprovalStatus } from '../../domain/approval';
import type { InboxQuery } from '../../domain/item';
import { liveViewerHeader } from '../../domain/live';
import type { ResolvedProposal } from '../../domain/proposal';
import type { CitedRead, ExtractionWrite, RecallChange, TurnRecall } from '../../domain/recall';
import type { RecallCall } from '../../domain/turn-tools';
import type { TurnOutcome } from '../../domain/message';
import type { TurnContext } from '../../domain/turn';
import type {
	AddressIssue,
	HomeAmendment,
	HomeArrival,
	HomeBirth,
	HomePost,
	HookDeliveryInput,
	HookIssue,
	MailSeen,
	RecallFixtureOptions
} from '../../ports/agent-homes';
import type { AgentDirectory } from '../../ports/agent-directory';
import type { ExtractPointer } from '../../ports/extract-homes';
import type { Interpreter } from '../../ports/interpreter';
import type { ReadRecord, StreamChunk, TurnNotes } from '../../ports/turn-homes';
import type { Turns } from '../../ports/turns';
import { createAgentDirectory } from '../d1/agent-directory';
import { AgentStore } from './agent-store';
import { unqueuedTurns } from './unqueued-turns';
import { deliverOutbox } from './deliver-outbox';
import {
	approvalFrame,
	broadcast,
	closeLive,
	dropViewer,
	liveCatchUpHeader,
	liveRefusal,
	messageFrame,
	openLive,
	readViewer,
	tokenFrame,
	watching
} from './live-sockets';
import { handOnDelayOf, queueExtract } from './queue-extract';
// Test only: run by `loadRecallFixture`, which refuses unless APP_ENV is test.
import { loadFixture } from './recall-fixture.testing';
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
// changes to the directory and granted actions from the outbox, stored messages to `Turns` by the
// turn watermark (stage 9), and arrivals that start turns (owner mail, a delivery to an
// `instruction` hook) by the arrival watermark (stage 7). The alarm is retried with backoff by the
// platform, re-armed on the next wake if it ever gives up, and nothing is forgotten until it has
// been handed on.
//
// Live chat (stage 8): the home also holds its viewers' WebSockets, accepted with the Hibernation
// API so it still costs nothing while idle. After every call that writes, it sends what the write
// committed to those sockets (`publish`). It holds no timer, no open RPC session, and no outgoing
// socket: any of them would keep it from hibernating, and from adopting new code with its sockets
// still connected (plan decision 12). A socket's state is in its attachment, never in a map here.
export class AgentHome extends DurableObject<Env> {
	private readonly store: AgentStore;
	private readonly directory: AgentDirectory;
	/**
	 * Where messages go to be answered: the turns Queue, whose consumer settles through the RPCs
	 * below (stage 6). Under `bun run dev` the home runs in a separate runtime Worker with no Queue
	 * bound (plan decision 12), so every message fails at once saying why (`unqueuedTurns`).
	 */
	private readonly turns: Turns;
	/**
	 * The interpret seam (`ports/interpreter.ts`): the extraction Queue's producer (recall R1). Null
	 * where no `EXTRACT` Queue is bound (`bun run dev`): nothing is extracted, and arrivals wait past
	 * the watermark for free. With one, every arrival and every action's reply also arms the alarm.
	 */
	private readonly interpreter: Interpreter | null;
	/**
	 * How long a short batch waits to fill before it is handed on (`recallRules.handOnDelayMs`; a
	 * test may shorten it with `EXTRACT_HANDON_MS`, outside production only).
	 */
	private readonly handOnDelayMs: number;
	/** False until birth. An unborn home answers every call from nothing and writes nothing. */
	private born = false;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		this.store = new AgentStore(ctx.storage);
		this.directory = createAgentDirectory(env.DB);
		const queue = (env as Partial<Env>).TURNS as Queue<TurnMessage> | undefined;
		this.turns = queue ? queueTurns(queue) : unqueuedTurns;
		const extract = (env as Partial<Env>).EXTRACT;
		this.interpreter = extract ? queueExtract(extract) : null;
		this.handOnDelayMs = handOnDelayOf(env);
		// A client's `ping` is answered `pong` by the runtime, without waking this object.
		ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
		ctx.blockConcurrencyWhile(async () => {
			this.born = this.store.wake();
			// An outbox left behind by a delivery that exhausted its retries, a message the turn
			// watermark has not yet handed on (stage 9), or an arrival the arrival watermark has not
			// (stage 7), is picked up again here.
			if (
				this.born &&
				(this.store.pending(1).length > 0 ||
					this.store.turnWaiting() ||
					this.store.arrivalWaiting(new Date()))
			) {
				await this.armDelivery();
			} else if (this.born) {
				// Items waiting to be handed on to extraction (recall R1): when their batch is due.
				await this.armHandOn();
			}
		});
	}

	/**
	 * Sets the home's one alarm for `at` (now by default), unless it is already set earlier: the
	 * earliest need wins, so a turn is never held back by a later hand-on. Alarms cost no rows.
	 */
	private async armDelivery(at = Date.now()): Promise<void> {
		const current = await this.ctx.storage.getAlarm();
		if (current === null || current > at) await this.ctx.storage.setAlarm(at);
	}

	/**
	 * Arms the alarm for when the items past `interpreted_through` are due to be handed on to
	 * extraction: at once for a full batch, otherwise once the oldest has waited the hand-on delay.
	 * Reads at most a batch of arrival times; nothing without an interpreter.
	 */
	private async armHandOn(): Promise<void> {
		if (!this.interpreter) return;
		const due = this.store.interpretDue(this.handOnDelayMs);
		if (due !== null) await this.armDelivery(Math.max(due, Date.now()));
	}

	/**
	 * Arms the alarm for the backlog (recall R2): at once when a gap or history batch can be handed
	 * on (or history's items are still being counted), else when a pause ends or a gap's turn comes.
	 * After a write-back, a refusal, or a settings change: nothing else wakes the backlog. Reads only.
	 */
	private async armBacklog(): Promise<void> {
		if (!this.interpreter) return;
		const now = Date.now();
		const step = this.store.backlogStep(now);
		if (step.kind !== 'none' || step.count) await this.armDelivery(now);
		else if (step.due !== null) await this.armDelivery(Math.max(step.due, now));
	}

	/** Null when the caller's organisation owns this home; otherwise why not. */
	private refusal(organizationId: string): HomeRefusal | null {
		if (!this.born) return 'not_found';
		const owner = this.store.owner();
		if (owner === null) return 'not_found';
		if (owner === 'unowned') return 'unowned';
		return owner.organizationId === organizationId ? null : 'not_found';
	}

	/**
	 * Sends what the store's writes committed since the last call to every live socket: each chat
	 * message given a new place in the feed, then each approval created or changed. Every entry
	 * point that can write ends here. It runs no SQL, and never throws into the call it follows: a
	 * frame that is not sent is recovered by the client's catch-up from its cursor.
	 */
	private publish(): void {
		try {
			const { messages, approvals } = this.store.takePublished();
			if (messages.length === 0 && approvals.length === 0) return;
			broadcast(
				this.ctx,
				[...messages.map(messageFrame), ...approvals.map(approvalFrame)],
				Date.now()
			);
		} catch (cause) {
			console.error('AgentHome could not publish to its live sockets', cause);
		}
	}

	/**
	 * The only `fetch` the home answers: a WebSocket upgrade from the app's `live` route, which has
	 * already checked the session and read the member row. The viewer arrives in `x-live-viewer`
	 * (JSON `LiveViewer`). The binding is reachable only from this account's Workers, so the header
	 * is the route's word. The home checks ownership, the cursor, and its limits, accepts the socket
	 * with its lease in the attachment, and sends `ready` and what changed since the cursor. A
	 * refusal is JSON (`404 not_found`, `409 unowned`, `400 invalid_cursor`, `429 too_many`), which
	 * the route turns into an accepted-and-closed socket. Reads only; no row is written.
	 */
	async fetch(request: Request): Promise<Response> {
		if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
			return liveRefusal(426, 'upgrade_required', 'This address only answers a WebSocket upgrade.');
		}
		const viewer = readViewer(request.headers.get(liveViewerHeader));
		if (!viewer) return liveRefusal(400, 'invalid_request');
		const refused = this.refusal(viewer.organizationId);
		if (refused === 'unowned') return liveRefusal(409, 'unowned', 'This home has no owner yet.');
		if (refused) return liveRefusal(404, 'not_found');

		const opening = this.store.catchUp(viewer.after);
		if (!opening) return liveRefusal(404, 'not_found');
		if (opening === 'invalid_cursor') return liveRefusal(400, 'invalid_cursor');

		const opened = openLive(
			this.ctx,
			() => {
				const pair = new WebSocketPair();
				return { client: pair[0], server: pair[1] };
			},
			viewer,
			opening,
			Date.now()
		);
		if (opened === 'too_many') return liveRefusal(429, 'too_many');
		return new Response(null, {
			status: 101,
			webSocket: opened.client,
			headers: { [liveCatchUpHeader]: String(opened.sent) }
		});
	}

	/**
	 * One batch of a reply being written, from the turns consumer: a `token` frame to every live
	 * socket. Runs no SQL and writes no row. `watching` is how many sockets it reached; at 0 the
	 * relay stops. Internal: by agent id, like the turn RPCs.
	 */
	async stream(chunk: StreamChunk) {
		return { watching: broadcast(this.ctx, [tokenFrame(chunk)], Date.now()) };
	}

	/**
	 * Closes every socket of a viewer who is no longer a member, at once. Runs no SQL. Internal: by
	 * agent id, from the membership hook. An unborn home has no sockets and closes none.
	 */
	async dropViewer(viewer: `user:${string}`) {
		return { closed: dropViewer(this.ctx, viewer) };
	}

	/**
	 * The socket only listens: anything a client sends closes it (`receive_only`). The literal
	 * `ping` never arrives here; the runtime answers it.
	 */
	async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
		if (message === 'ping') return;
		closeLive(ws, 'receive_only');
	}

	/** Completes the closing handshake. There is nothing to clean up: no row, no map of sockets. */
	async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
		try {
			if (code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code)) {
				ws.close(code, reason);
			} else {
				ws.close();
			}
		} catch {
			// The outgoing side was already closed (the home closed it first).
		}
	}

	async webSocketError(_ws: WebSocket, error: unknown): Promise<void> {
		console.warn('AgentHome live socket error', error);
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
		try {
			const posted = await this.store.post(post);
			if (posted && posted !== 'conflict') await this.armDelivery();
			return posted ?? 'not_found';
		} finally {
			this.publish();
		}
	}

	/** The change feed after `after`. `invalid_cursor`: not a cursor this conversation gave out. */
	async messages(organizationId: string, after: string | null, limit: number) {
		return this.refusal(organizationId) ?? this.store.messages(after, limit);
	}

	/** The newest chat messages by arrival, a page at a time, with the feed's head (stage 8). */
	async latest(organizationId: string, before: string | null, limit: number) {
		return this.refusal(organizationId) ?? this.store.latest(before, limit) ?? 'not_found';
	}

	/** Every first read of the agent page, in one event (stage 8). The same for every member. */
	async opening(organizationId: string) {
		return this.refusal(organizationId) ?? this.store.opening(new Date()) ?? 'not_found';
	}

	/**
	 * Stores an email or voice item and returns at once. Nothing thinks about it here; owner mail is
	 * stored `delivered`, and the alarm hands its turn on. With `via`, the address is checked again
	 * inside the store's transaction: `{ refused }` stored nothing.
	 */
	async arrive(arrival: HomeArrival) {
		if (!this.born) return 'not_found' as const;
		const arrived = await this.store.arrive(arrival);
		if (!arrived) return 'not_found' as const;
		if ('item' in arrived && !arrived.duplicate) {
			if (arrived.item.status === 'delivered') await this.armDelivery();
			else await this.armHandOn();
		}
		return arrived;
	}

	/**
	 * A delivery to one of this agent's hooks: the hook, the window (against this object's clock),
	 * the signature, and the item, in one call. The route never sees a secret. An unborn agent is
	 * `hook_not_found`, and nothing is written.
	 */
	async receiveHook(input: HookDeliveryInput) {
		if (!this.born) return { ok: false, reason: 'hook_not_found' } as const;
		const received = await this.store.receiveHook(input, new Date());
		if (received.ok && !received.arrived.duplicate) {
			if (received.arrived.item.status === 'delivered') await this.armDelivery();
			else await this.armHandOn();
		}
		return received;
	}

	async inbox(organizationId: string, query: InboxQuery) {
		return this.refusal(organizationId) ?? this.store.inbox(query);
	}

	async item(organizationId: string, itemId: string) {
		return this.refusal(organizationId) ?? this.store.item(itemId);
	}

	async issueHook(organizationId: string, issue: HookIssue) {
		return this.refusal(organizationId) ?? (await this.store.issueHook(issue)) ?? 'not_found';
	}

	async hooks(organizationId: string, cursor: string | null, limit: number) {
		return this.refusal(organizationId) ?? this.store.hooks(cursor, limit, new Date());
	}

	/** Null: no such hook. */
	async revokeHook(organizationId: string, hookId: string, change: { actor: string; at: Date }) {
		return this.refusal(organizationId) ?? (await this.store.revokeHook(hookId, change));
	}

	async legacyHook(organizationId: string) {
		return this.refusal(organizationId) ?? this.store.legacyHook();
	}

	async issueAddress(organizationId: string, issue: AddressIssue) {
		return this.refusal(organizationId) ?? (await this.store.issueAddress(issue)) ?? 'not_found';
	}

	async addresses(organizationId: string, cursor: string | null, limit: number) {
		return this.refusal(organizationId) ?? this.store.addresses(cursor, limit);
	}

	/**
	 * For mail to one of this agent's addresses: whether the address takes it, who owns the home,
	 * and the arrival the message already made, recording a second path's `via` edge. One call
	 * decides whether to read the rest.
	 */
	async admit(addressId: string, seen: MailSeen) {
		if (!this.born) return null;
		return this.store.admit(addressId, seen);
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
	async settle(messageId: string, outcome: TurnOutcome, notes: TurnNotes | null = null) {
		if (!this.born) return null;
		try {
			return await this.store.settle(messageId, outcome, new Date(), notes);
		} finally {
			this.publish();
		}
	}

	// The turn RPCs (agents stage 6). Internal: called by the turns consumer with the agent id it
	// read off the Queue, never by an owner. Each is one read, or one transaction.

	/** What a turn reads, and whether it is tainted. Null: settled, unknown, or nothing to answer. */
	async turnContext(messageId: string, attempt?: number): Promise<TurnContext | null> {
		if (!this.born) return null;
		const context = this.store.turnContext(messageId, attempt);
		// `live`: someone is watching, so the turn relays its reply as it is written. In memory.
		return context && { ...context, live: watching(this.ctx) > 0 };
	}

	/** A granted action, its approval, and the agent, for the consumer to run. */
	async actionContext(actionId: string) {
		if (!this.born) return null;
		return this.store.actionContext(actionId);
	}

	/** Records a turn's proposed action before anything is dispatched (ADR 0005 rule 5b). */
	async propose(
		messageId: string,
		proposals: readonly ResolvedProposal[],
		tainted: boolean,
		extras: {
			readonly cites: readonly CitedRead[];
			readonly recall: TurnRecall | null;
		} | null = null
	) {
		if (!this.born) return null;
		try {
			return await this.store.propose(messageId, proposals, tainted, new Date(), extras);
		} finally {
			this.publish();
		}
	}

	/** Records what became of a dispatched action, once, with its receipt and the agent's reply. */
	async complete(
		actionId: string,
		outcome: ActionOutcome,
		say: string,
		recall: TurnRecall | null = null
	) {
		if (!this.born) return null;
		try {
			const completed = await this.store.complete(actionId, outcome, say, new Date(), recall);
			// The action's reply is extracted (recall R1): the alarm hands it on.
			if (completed) await this.armHandOn();
			return completed;
		} finally {
			this.publish();
		}
	}

	// The extraction RPCs (recall R1). Internal: called by the extraction consumer with the agent id
	// it read off the `address-extract` Queue, never by an owner. Each is one read, or one
	// transaction.

	/** The extractable items of a handed-on range, with candidate nodes. Reads only. */
	async extractionBatch(pointer: ExtractPointer) {
		if (!this.born) return null;
		return this.store.extractionBatch(pointer);
	}

	/**
	 * Writes a validated batch back, once per `(n, version)`. It gives no chat row a place in the
	 * feed, so there is nothing to publish; it publishes anyway, as every writing call does.
	 */
	async recordExtraction(write: ExtractionWrite) {
		if (!this.born) return null;
		try {
			const recorded = this.store.recordExtraction(write);
			// A backlog batch written back (recall R2): the next one, if any, is handed on now.
			if (recorded) await this.armBacklog();
			return recorded;
		} finally {
			this.publish();
		}
	}

	// The recall RPCs (recall R2). `recall` and `recordRead` are the turns consumer's, by agent id;
	// `recallStatus` and `changeRecall` are owner-scoped; `loadRecallFixture` is test only.

	/** One recall call of a turn: read-only, so nothing is published. */
	async recall(_turnId: string, call: RecallCall) {
		if (!this.born) return null;
		return this.store.recallAnswer(call);
	}

	/** A thread a turn read: its pointer and topics, once per (turn, address, version). */
	async recordRead(read: ReadRecord) {
		if (!this.born) return null;
		return this.store.recordRead(read);
	}

	async recallStatus(organizationId: string) {
		return this.refusal(organizationId) ?? this.store.recallStatus(new Date());
	}

	/** An admin's change (the route checked `agent: manage`). The backlog may now have work. */
	async changeRecall(organizationId: string, change: RecallChange, by: string) {
		const refused = this.refusal(organizationId);
		if (refused) return refused;
		const status = this.store.changeRecall(change, by, new Date());
		if (!status) return 'not_found' as const;
		// Recall on again, or history on: whatever waits is handed on by the alarm.
		await this.armHandOn();
		await this.armBacklog();
		return status;
	}

	/**
	 * Test only: R1's fixture, through the home's own write paths. Refused (throws) unless this
	 * Worker runs with `APP_ENV=test`, whatever the route checked, so no other environment runs the
	 * fixture's code.
	 */
	async loadRecallFixture(organizationId: string, options: RecallFixtureOptions) {
		if ((this.env as { APP_ENV?: string }).APP_ENV !== 'test') {
			throw new Error('The recall fixture loads only where APP_ENV is test.');
		}
		const refused = this.refusal(organizationId);
		if (refused) return refused;
		try {
			return (await this.store.loadRecallFixture(options, loadFixture)) ?? 'not_found';
		} finally {
			this.publish();
		}
	}

	/**
	 * The consumer could not extract a batch (recall R2): a gap or history batch is no longer out,
	 * and history pauses. The backlog is looked at again for when it may go on.
	 */
	async extractionRefused(
		pointer: ExtractPointer,
		reason: 'budget_used' | 'no_key' | 'failed'
	): Promise<void> {
		if (!this.born) return;
		this.store.extractionRefused(pointer, reason, new Date());
		await this.armBacklog();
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
		try {
			const resolved = this.store.resolveApproval(approvalId, change);
			if (resolved && resolved !== 'conflict' && change.decision === 'grant') {
				await this.armDelivery();
			}
			return resolved;
		} finally {
			this.publish();
		}
	}

	/** Delivers the outbox in order. A failure throws, and the platform retries the alarm. */
	async alarm(): Promise<void> {
		if (!this.born) return;
		try {
			const next = await deliverOutbox(this.store, {
				directory: this.directory,
				turns: this.turns,
				interpreter: this.interpreter,
				handOnDelayMs: this.handOnDelayMs,
				now: () => new Date()
			});
			// A short batch still filling: the alarm comes back when it is due (recall R1).
			if (next !== null) await this.armDelivery(next);
		} finally {
			// `markThinking` of a chat root, and a turn the placeholder settled at once. A pass that
			// threw part-way still publishes what it committed.
			this.publish();
		}
	}
}
