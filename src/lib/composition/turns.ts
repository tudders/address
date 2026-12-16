// The turns consumer (agents stage 6): where a turn root becomes, at most, one accountable action. A
// root is a member's chat message, or, since stage 7, owner mail or a delivery to an `instruction`
// hook; the consumer is the same for each, and only the meters' `channel` tells them apart. `queue()` in worker.js hands each `address-turns` message to the internal
// `/hooks/turns` route, which calls `consumeTurn` here. Composition, because a turn joins four
// modules: the agent's home (agents), the model call (thinking), the place (places), and the
// authority re-check (auth).
//
// One turn, start to end (stage 6 plan, "Design notes"):
//
//   1. Ask the home for the turn's context. A settled message ends here. A message that already has
//      an action skips the model and resumes at dispatch.
//   2. Think, on the agent's key and within its budget, outside any Durable Object. A refusal
//      settles the message `refused`. Since recall R2 the thought is a bounded loop (seam 5): the
//      model is offered the turn's tools (`turnTools`: the actions always, the recall tools and
//      `read_thread` when the home offers recall) and native web search, and each step's calls run
//      in `turn-tools.ts` (at most 24 look-ups, 6 at once, 13 model calls) until a step answers in text or
//      calls its one action. When someone is watching the agent's page (stage 8), each step's
//      words are relayed to the home as the model writes them (`live-relay.ts`), each step a new
//      attempt: a preview, never stored, parsed, or acted on.
//   3. The loop's end. An action call goes to `home.propose`, which gates it (rule 5b) and records
//      it, with the reads it cites, before anything happens; text is the reply, with its web
//      sources, and settles the message. Either way the turn is tainted when anything the loop
//      read was outside content: a recall answer's content piece, a thread, or the web.
//   4. For a `ready` action: re-check the initiator (a member by role, a mail sender by verified
//      address, both on the D1 primary; a hook by not being revoked) and any approver, then
//      dispatch to the place with the action id and input hash.
//   5. `home.complete` records the result, its receipt, and the reply, once.
//   6. Write the `interaction` point, and a `security` point for each gate decision.
//
// Every step after 3 is keyed by the action id, so a redelivery after the place committed gets the
// place's first result and completes once. A redelivery before 3 may pay for a second model call,
// but `propose` is unique per message, so it never makes a second action.

import {
	actionReasonText,
	checkAuthority,
	dispatchOf,
	gateResultOf,
	parseTurnMessage,
	replyText,
	turnFinalInstruction,
	turnHomesFor,
	turnToolRules,
	turnTools,
	unfinishedReply,
	withSources,
	type Action,
	type ActionContext,
	type ActionOutcome,
	type ActionResult,
	type ActionTool,
	type HomeMeter,
	type Memberships,
	type TurnChannel,
	type ResolvedProposal,
	type TurnAgent,
	type TurnContext,
	type TurnHomes,
	type TurnMessage,
	type TurnPart,
	type TurnRecall
} from '$lib/modules/agents/server';
import {
	createMembershipReader,
	isOrganisationRole,
	roleHasPermission
} from '$lib/modules/auth/server';
import { labelFrom, type Post, type Thread } from '$lib/modules/places/client';
import { createPlaces, type OpenedPlace, type Result } from '$lib/modules/places/server';
import type { PromptPart } from '$lib/modules/thinking/client';
import type { AgentRef, Citation, ThinkInput, Thought } from '$lib/modules/thinking/server';
import { createLiveRelay } from './live-relay';
import {
	estimatePlatformCost,
	metersFor,
	type InteractionPoint,
	type MeterChannel,
	type Meters,
	type RecallPoint
} from './meters';
import { thinkingFor } from './thinking';
import { createTurnToolRun } from './turn-tools';

// --- the place's side (places) -----------------------------------------------------------------

export interface PlaceActionRef {
	readonly id: string;
	readonly inputHash: string;
}

export type PlaceAnswer<T> =
	| { readonly ok: true; readonly value: T }
	| { readonly ok: false; readonly reason: 'conflict' | 'no_place' };

/** Dispatch to a place as the agent, carrying the action id and hash (models.md, "Place actions"). */
export interface TurnPlaces {
	/** A label or `place:<id>`, resolved within the organisation; null when it has no such place. */
	resolve(organizationId: string, place: string): Promise<string | null>;
	createForum(input: {
		readonly organizationId: string;
		readonly agentId: string;
		readonly placeId: string;
		readonly title: string;
		readonly visibility: 'organisation' | 'public';
		readonly action: PlaceActionRef;
	}): Promise<PlaceAnswer<{ placeId: string; reused: boolean; receiptId: string | null }>>;
	post(input: {
		readonly organizationId: string;
		readonly agentId: string;
		readonly placeId: string;
		readonly threadId: string | null;
		readonly title: string | null;
		readonly body: string;
		readonly action: PlaceActionRef;
	}): Promise<PlaceAnswer<{ threadId: string; postId: string; receiptId: string }>>;
	/**
	 * Recall R2 (`read_thread`): up to `limit` posts of a thread after post sequence `after` (null:
	 * from the start), read as the agent, in the agent's own organisation only. `label` is the
	 * forum's, for the answer and the read pointer; null for a forum reached by id only.
	 */
	readThread(input: {
		readonly organizationId: string;
		readonly agentId: string;
		readonly placeId: string;
		readonly threadId: string;
		readonly after: number | null;
		readonly limit: number;
	}): Promise<
		PlaceAnswer<{
			label: string | null;
			thread: Thread;
			posts: readonly Post[];
			more: boolean;
		}>
	>;
	/** Recall R2 (`read_thread` without a thread): a forum's most recently active threads. */
	listThreads(input: {
		readonly organizationId: string;
		readonly agentId: string;
		readonly placeId: string;
		readonly cursor: string | null;
		readonly limit: number;
	}): Promise<
		PlaceAnswer<{ label: string | null; threads: readonly Thread[]; cursor: string | null }>
	>;
}

// --- everything the consumer needs ---------------------------------------------------------------

export interface TurnPorts {
	/** The agents' homes, by agent id: internal RPCs, never reachable from a person's request. */
	homes: TurnHomes;
	think(input: ThinkInput): Promise<Thought>;
	places: TurnPlaces;
	/** Membership now, from the D1 primary: one row per executed action (stage 6 decision 13). */
	memberships: Memberships;
	/** Whether a role may approve an action (`agent: manage`). */
	mayApprove(role: string): boolean;
	meters: Meters;
	now(): Date;
}

export interface Delivery {
	/** 1 on the first delivery. */
	readonly attempt: number;
	/** No retry follows this one. */
	readonly final: boolean;
}

export type Consumed = 'done' | 'malformed' | 'gave_up';

// --- the turn's running tally, for the meters ------------------------------------------------------

class Tally {
	homeRows: number;
	homeCalls = 0;
	homeBytes = 0;
	firstHomeBytes: number | null = null;
	ledgerRows = 0;
	ledgerBytes = 0;
	ledgerCalls = 0;
	modelAttempts = 0;
	model: string | null = null;
	ownerPaid = 0;
	placeCalls = 0;
	suspect = 0;
	tainted = false;
	tool: ActionTool | null = null;
	/** Which channel started the turn: chat until the home says otherwise. */
	channel: MeterChannel = 'chat';
	/** `stream` calls made to relay the reply to its watchers (stage 8). */
	liveCalls = 0;
	/** From when the home stored the root to the first `stream` call; null when there was none. */
	firstTokenMs: number | null = null;
	/** Recall R2: the loop's model calls that answered, its look-ups, their rows read, pointers. */
	steps = 0;
	recallCalls = 0;
	recallRowsRead = 0;
	reads = 0;

	constructor(
		homeRows: number,
		private readonly started: number
	) {
		this.homeRows = homeRows;
	}

	home(meter: HomeMeter | undefined): void {
		this.homeCalls++;
		if (!meter) return;
		this.homeRows += meter.rowsWritten;
		this.homeBytes = meter.databaseSize;
		this.firstHomeBytes ??= meter.databaseSize;
	}

	action(action: Pick<Action, 'tool' | 'tainted'>): void {
		this.tool = action.tool === 'create_forum' || action.tool === 'post' ? action.tool : null;
		this.tainted = action.tainted;
	}

	/** What the relay did, once it has closed. `receivedAt` is the root's, from the home. */
	live(relayed: { calls: number; firstAt: number | null }, receivedAt: Date): void {
		this.liveCalls += relayed.calls;
		if (relayed.firstAt === null || this.firstTokenMs !== null) return;
		const received = new Date(receivedAt).getTime();
		// A root with no readable time has no first-token time: never a made-up one.
		if (Number.isFinite(received)) this.firstTokenMs = Math.max(0, relayed.firstAt - received);
	}

	/**
	 * What the loop's look-ups did (recall R2). Each recall call is one more home request and each
	 * `read_thread` one more place request; a pointer's rows are recall's, never the turn's.
	 */
	recall(points: readonly RecallPoint[]): void {
		for (const point of points) {
			if (point.kind === 'read') {
				this.reads++;
				this.homeCalls++;
				continue;
			}
			this.recallCalls++;
			this.recallRowsRead += point.rowsRead;
			if (point.outcome === 'invalid' || point.outcome === 'limit') continue;
			if (point.tool === 'read_thread') this.placeCalls++;
			else this.homeCalls++;
		}
	}

	thought(thought: Thought): void {
		this.ledgerRows += thought.meter.ledgerRowsWritten;
		this.ledgerBytes = thought.meter.ledgerBytes || this.ledgerBytes;
		// Settings reads, reserves, extends, and settles, as the thought counted them (recall R2).
		this.ledgerCalls += thought.meter.ledgerCalls;
		this.steps += thought.steps;
		this.modelAttempts += thought.attempts;
		this.suspect += thought.screening.filter((part) => part.screening.verdict === 'suspect').length;
		if (thought.ok) {
			this.model = thought.model;
			// Owner-paid is the recorded cost when the agent's key ran it; a rehearsal costs nobody.
			this.ownerPaid += thought.rehearsed ? 0 : (thought.usage?.costMicroUsd ?? 0);
		}
	}

	point(
		at: Date,
		fields: Pick<
			InteractionPoint,
			'agentId' | 'phase' | 'outcome' | 'refusal' | 'messageId' | 'actionId' | 'queueAttempt'
		>
	): InteractionPoint {
		return {
			...fields,
			channel: this.channel,
			tainted: this.tainted,
			tool: this.tool,
			model: this.model,
			homeRowsWritten: this.homeRows,
			ledgerRowsWritten: this.ledgerRows,
			homeBytes: this.homeBytes,
			homeBytesDelta: this.homeBytes - (this.firstHomeBytes ?? this.homeBytes),
			ledgerBytes: this.ledgerBytes,
			modelAttempts: this.modelAttempts,
			ownerPaidMicroUsd: this.ownerPaid,
			platformPaidMicroUsd: estimatePlatformCost({
				sqliteRowsWritten: this.homeRows + this.ledgerRows,
				durableObjectRequests: this.homeCalls + this.ledgerCalls + this.placeCalls,
				queueMessages: 1,
				liveCalls: this.liveCalls
			}),
			latencyMs: Math.max(0, at.getTime() - this.started),
			liveCalls: this.liveCalls,
			firstTokenMs: this.firstTokenMs,
			steps: this.steps,
			recallCalls: this.recallCalls,
			recallRowsRead: this.recallRowsRead,
			reads: this.reads
		};
	}
}

// --- the consumer -------------------------------------------------------------------------------

function promptPartOf(part: TurnPart): PromptPart {
	if (part.trust === 'instruction') {
		return { trust: 'instruction', role: part.role, content: part.text };
	}
	if (part.trust === 'self') return { trust: 'self', content: part.text };
	return { trust: 'content', source: part.source, content: part.text };
}

/**
 * The turn's prompt (recall R2): the home's parts, with two platform facts after the constitution
 * that only the consumer knows when it runs. Today's date, so "in July" and a web search mean the
 * right year; and, when recall is offered, who is asking, so "I" can be looked up by its key (the
 * root's author: `user:…` or `person:…`, never a hook's). Instructions the platform writes, so they
 * are `instruction` and never taint.
 */
export function promptPartsOf(context: TurnContext, now: Date): PromptPart[] {
	const parts = context.parts.map(promptPartOf);
	const [first] = parts;
	if (first?.trust !== 'instruction' || first.role !== 'system') return parts;
	const facts = [`Today is ${now.toISOString().slice(0, 10)} (UTC).`];
	if (context.recall.offered) {
		facts.push(
			`The person asking you is ${context.message.author}: what you remember about them is filed under that key.`
		);
	}
	return [{ ...first, content: `${first.content}\n\n${facts.join(' ')}` }, ...parts.slice(1)];
}

function agentRefOf(agent: TurnAgent): AgentRef {
	const { jurisdiction } = agent;
	return {
		id: agent.id,
		name: agent.name,
		jurisdiction: jurisdiction === 'eu' || jurisdiction === 'fedramp' ? jurisdiction : null
	};
}

/** What the agent says once its action is done. */
function sayFor(action: Action, result: ActionResult): string {
	const place = `place:${result.placeId}`;
	const title = action.input.tool === 'create_forum' ? action.input.title : null;
	if (result.kind === 'created') return `Created the forum ${title} (${place})`;
	if (result.kind === 'reused') {
		return `The forum ${title} already exists (${place}), so I'll use it.`;
	}
	return `Posted (${place}/post/${result.postId})`;
}

/**
 * Runs one queue message. Resolves when the message is done with (acknowledge it); throws when it
 * should be retried. On the final attempt a failure settles the message `failed` instead of
 * throwing, so a turn is never left `thinking`.
 */
export async function consumeTurn(
	ports: TurnPorts,
	raw: unknown,
	delivery: Delivery
): Promise<Consumed> {
	const message = parseTurnMessage(raw);
	if (!message) {
		console.error('turns: a malformed message was acknowledged', describeRaw(raw));
		return 'malformed';
	}
	const tally = new Tally(message.homeRows, ports.now().getTime());
	try {
		if (message.kind === 'turn') await runTurn(ports, message, delivery, tally);
		else await runAction(ports, message, delivery, tally);
		return 'done';
	} catch (cause) {
		if (!delivery.final) throw cause;
		console.error('turns: the last attempt failed; giving up', cause);
		await giveUp(ports, message, delivery, tally);
		return 'gave_up';
	}
}

/** The meters' channel for a root's: the same words (stage 7, decision 9), and chat if unknown. */
function channelOf(channel: TurnChannel | undefined): MeterChannel {
	return channel === 'email' || channel === 'webhook' ? channel : 'chat';
}

/** Only the shape of a bad message, never its contents. */
function describeRaw(raw: unknown): string {
	if (typeof raw !== 'object' || raw === null) return typeof raw;
	return `keys: ${Object.keys(raw).slice(0, 8).join(', ')}`;
}

async function runTurn(
	ports: TurnPorts,
	message: Extract<TurnMessage, { kind: 'turn' }>,
	delivery: Delivery,
	tally: Tally
): Promise<void> {
	const { homes } = ports;
	const { agentId, messageId } = message;
	const context = await homes.turnContext(agentId, messageId, delivery.attempt);
	tally.home(context?.meter);
	// Settled, unknown, not a turn root, or already being answered by another delivery: nothing to do.
	if (!context) return;
	const channel = channelOf(context.message.channel);
	tally.channel = channel;
	// A webhook's words usually relay someone else's, so its turn is always tainted (rule 5b). The
	// home decides this too; saying it again here costs nothing and never loosens it.
	const tainted = context.tainted || channel === 'webhook';
	tally.tainted = tainted;
	const resumable = (action: Action): ActionContext => ({
		action,
		approval: null,
		agent: context.agent,
		initiator: context.initiator,
		channel
	});

	// Already proposed: resume the action, never think or propose again.
	if (context.action) {
		tally.action(context.action);
		if (context.action.status === 'ready') {
			await execute(ports, resumable(context.action), message, delivery, tally);
		}
		return;
	}

	const point = (
		outcome: InteractionPoint['outcome'],
		refusal: string | null,
		actionId: string | null = null
	) =>
		ports.meters.interaction(
			tally.point(ports.now(), {
				agentId,
				phase: 'turn',
				outcome,
				refusal,
				messageId,
				actionId,
				queueAttempt: delivery.attempt
			})
		);

	// Someone has the agent's page open: relay the reply's words to the home as they are written
	// (stage 8). Nobody watching means no relay and no `onText`, so the model is not even asked to
	// stream, and the turn costs what it did in stage 7.
	const relay = context.live
		? createLiveRelay({
				homes,
				agentId,
				causeId: messageId,
				answering: context.answering ?? null,
				now: () => ports.now().getTime()
			})
		: null;
	// The loop (recall R2, seam 5): the actions are always offered, the look-ups only when the home
	// offers recall (never on a hook's turn), and web search on every turn; the model chooses.
	const run = createTurnToolRun({ ports, context });
	let thought: Thought;
	try {
		thought = await ports.think({
			organizationId: context.agent.organizationId,
			agent: agentRefOf(context.agent),
			task: 'plan',
			messages: promptPartsOf(context, ports.now()),
			causeId: messageId,
			tools: turnTools({ recall: context.recall.offered }),
			onToolCalls: (calls, step) => run.onToolCalls(calls, step),
			maxSteps: turnToolRules.steps,
			// Before the step that may call no tool: answer now, from what was found.
			finalInstruction: turnFinalInstruction,
			webSearch: true,
			...(relay ? { onText: (delta: string, attempt: number) => relay.onText(delta, attempt) } : {})
		});
	} finally {
		// Before anything settles, and also when the thought threw: the last `stream` call has
		// returned, so no token can reach a socket after the reply does, and the meter counts it.
		if (relay) tally.live(await relay.close(), context.message.receivedAt);
		// What the look-ups did, written even when the thought threw: they happened.
		tally.recall(run.points);
		for (const recalled of run.points) ports.meters.recall(recalled);
	}
	tally.thought(thought);

	// The summary of what the loop looked up, for the reply's `meta.recall`; null when it looked
	// nothing up.
	const recall: TurnRecall | null =
		run.summary.calls.length > 0 ? { ...run.summary, steps: thought.steps } : null;
	// Rule 5b over the loop: a content piece in a recall answer, a thread, or the web (decision 4)
	// taints the turn. The home ORs in its own reading; this is what it cannot see.
	const loopTainted =
		tainted ||
		run.tainted ||
		(thought.ok && (thought.citations.length > 0 || thought.searches > 0));
	tally.tainted = loopTainted;

	if (!thought.ok) {
		const outcome = { kind: 'refused', reason: thought.refusal.message } as const;
		const notes = { tainted: loopTainted, recall };
		tally.home((await homes.settle(agentId, messageId, outcome, notes))?.meter);
		point('refused', thought.refusal.code);
		return;
	}

	const proposal = run.proposal;
	if (!proposal) {
		// A last step that still wrote nothing: say so, and what the look-ups found.
		const said = replyText(thought.text) || unfinishedReply(recall);
		const outcome = { kind: 'answered', body: withSources(said, thought.citations) } as const;
		const notes = { tainted: loopTainted, recall };
		tally.home((await homes.settle(agentId, messageId, outcome, notes))?.meter);
		point('answered', null);
		return;
	}

	const resolved: ResolvedProposal =
		proposal.tool === 'post'
			? {
					...proposal,
					place: await ports.places.resolve(context.agent.organizationId, proposal.place)
				}
			: proposal;
	const proposed = await homes.propose(agentId, messageId, [resolved], loopTainted, {
		cites: run.cites,
		recall
	});
	tally.home(proposed?.meter);
	if (!proposed) return; // settled meanwhile, with no action

	const { action, gate } = proposed;
	tally.action(action);
	ports.meters.security({
		agentId,
		channel,
		gate: gateResultOf(gate),
		tool: tally.tool,
		tainted: action.tainted,
		reason: gate.decision === 'run' ? null : gate.reason,
		actionId: action.id,
		suspectScreenings: tally.suspect
	});

	if (gate.decision === 'approval') {
		point('approval', gate.reason, action.id);
		return;
	}
	if (gate.decision === 'refused') {
		point('refused', gate.reason, action.id);
		return;
	}
	if (action.status === 'ready') {
		await execute(ports, resumable(action), message, delivery, tally, {
			citations: thought.citations,
			recall
		});
	}
}

async function runAction(
	ports: TurnPorts,
	message: Extract<TurnMessage, { kind: 'action' }>,
	delivery: Delivery,
	tally: Tally
): Promise<void> {
	const context = await ports.homes.actionContext(message.agentId, message.actionId);
	tally.home(undefined);
	if (!context || context.action.status !== 'ready') return; // done, refused, or unknown
	tally.channel = channelOf(context.channel);
	tally.action(context.action);
	await execute(ports, context, message, delivery, tally);
}

/**
 * Steps 4 to 6 for a `ready` action: authority, dispatch, complete, meter. `loop` (recall R2): when
 * the action runs in the turn that proposed it, the web sources its reply carries and the turn's
 * recall summary for that reply. An action run later (granted, or redelivered) has neither.
 */
async function execute(
	ports: TurnPorts,
	context: ActionContext,
	message: TurnMessage,
	delivery: Delivery,
	tally: Tally,
	loop: {
		readonly citations: readonly Citation[];
		readonly recall: TurnRecall | null;
	} | null = null
): Promise<void> {
	const { action, agent } = context;
	// Whoever asked must still be able to: the action's own initiator, re-read just now.
	const lost = await checkAuthority(
		{ memberships: ports.memberships, mayApprove: ports.mayApprove },
		context
	);
	const outcome: ActionOutcome = lost
		? { ok: false, reason: lost }
		: await dispatch(ports, agent, action, tally);

	const say = outcome.ok
		? withSources(sayFor(action, outcome.result), loop?.citations ?? [])
		: actionReasonText(outcome.reason, agent.name);
	const completed = loop
		? await ports.homes.complete(agent.id, action.id, outcome, say, loop.recall)
		: await ports.homes.complete(agent.id, action.id, outcome, say);
	tally.home(completed?.meter);

	if (lost) {
		ports.meters.security({
			agentId: agent.id,
			channel: tally.channel,
			gate: 'authority_lost',
			tool: tally.tool,
			tainted: action.tainted,
			reason: lost,
			actionId: action.id,
			suspectScreenings: tally.suspect
		});
	}
	ports.meters.interaction(
		tally.point(ports.now(), {
			agentId: agent.id,
			phase: 'action',
			outcome: outcome.ok
				? outcome.result.kind === 'reused'
					? 'reused'
					: 'completed'
				: outcome.failed
					? 'failed'
					: 'refused',
			refusal: outcome.ok ? null : outcome.reason,
			messageId: message.kind === 'turn' ? message.messageId : action.messageId,
			actionId: action.id,
			queueAttempt: delivery.attempt
		})
	);
}

/** Hands the action to the place with its id and hash. The place answers its first result. */
async function dispatch(
	ports: TurnPorts,
	agent: TurnAgent,
	action: Action,
	tally: Tally
): Promise<ActionOutcome> {
	const work = dispatchOf(action);
	// A ready action always names its place; one that does not is refused, never guessed at.
	if (!work) return { ok: false, reason: 'no_place' };
	const ref = { id: work.actionId, inputHash: work.inputHash };
	tally.placeCalls++;

	if (work.tool === 'create_forum') {
		const created = await ports.places.createForum({
			organizationId: agent.organizationId,
			agentId: agent.id,
			placeId: work.placeId,
			title: work.title,
			visibility: work.visibility,
			action: ref
		});
		if (!created.ok) {
			return { ok: false, reason: created.reason, failed: created.reason === 'conflict' };
		}
		const { placeId, reused, receiptId } = created.value;
		return reused || !receiptId
			? { ok: true, result: { kind: 'reused', placeId } }
			: { ok: true, result: { kind: 'created', placeId, placeReceiptId: receiptId } };
	}

	const posted = await ports.places.post({
		organizationId: agent.organizationId,
		agentId: agent.id,
		placeId: work.placeId,
		threadId: work.threadId,
		title: work.title,
		body: work.body,
		action: ref
	});
	if (!posted.ok) {
		return { ok: false, reason: posted.reason, failed: posted.reason === 'conflict' };
	}
	return {
		ok: true,
		result: {
			kind: 'posted',
			placeId: work.placeId,
			threadId: posted.value.threadId,
			postId: posted.value.postId,
			placeReceiptId: posted.value.receiptId
		}
	};
}

/**
 * The last attempt failed. The message settles `failed`, so it is never left `thinking`. An action
 * already recorded stays `ready` (unconfirmed): re-dispatching it is safe, but nothing does yet
 * (stage 6 plan, "Out of scope").
 */
async function giveUp(
	ports: TurnPorts,
	message: TurnMessage,
	delivery: Delivery,
	tally: Tally
): Promise<void> {
	if (message.kind !== 'turn') return;
	const { agentId, messageId } = message;
	let name = 'Your agent';
	try {
		name = (await ports.homes.turnContext(agentId, messageId))?.agent.name ?? name;
	} catch {
		// The home may be what failed; settle with the generic name.
	}
	const reason = `${name} could not finish this.`;
	await ports.homes.settle(agentId, messageId, { kind: 'failed', reason });
	ports.meters.interaction(
		tally.point(ports.now(), {
			agentId,
			phase: 'turn',
			outcome: 'failed',
			refusal: null,
			messageId,
			actionId: null,
			queueAttempt: delivery.attempt
		})
	);
}

// --- wiring -------------------------------------------------------------------------------------

/** A places refusal the consumer records; anything else is thrown, and the Queue retries it. */
function placeAnswer<T, U>(result: Result<T>, value: (value: T) => U): PlaceAnswer<U> {
	if (result.ok) return { ok: true, value: value(result.value) };
	if (result.error.code === 'conflict') return { ok: false, reason: 'conflict' };
	if (result.error.code === 'not_found') return { ok: false, reason: 'no_place' };
	throw result.error;
}

/** The places side: as the agent, through the places module's own use cases. */
export function turnPlacesFor(env: Env): TurnPlaces {
	const places = createPlaces(env);
	return {
		async resolve(organizationId, place) {
			// Ids and labels resolve the same way: only the organisation's own place counts, so a
			// model-proposed `place:<id>` cannot point the agent at another organisation's public place.
			const ref = place.startsWith('place:') ? place.slice('place:'.length) : labelFrom(place);
			if (!ref) return null;
			const opened = await places.open({ organizationId, actor: null }, ref);
			if (!opened.ok || opened.value.listing.organizationId !== organizationId) return null;
			return opened.value.listing.placeId;
		},
		async createForum(input) {
			const created = await places.create({
				organizationId: input.organizationId,
				actor: `agent:${input.agentId}`,
				placeId: input.placeId,
				title: input.title,
				slug: labelFrom(input.title),
				visibility: input.visibility,
				action: input.action,
				ifLabelTaken: 'reuse'
			});
			return placeAnswer(created, (value) => ({
				placeId: value.listing.placeId,
				reused: value.reused,
				receiptId: value.receipt?.id ?? null
			}));
		},
		async post(input) {
			const opened = await places.open(
				{ organizationId: input.organizationId, actor: `agent:${input.agentId}` },
				input.placeId
			);
			if (!opened.ok) return placeAnswer(opened, () => null as never);
			// Re-checked at dispatch: an agent posts only in its own organisation's places.
			if (opened.value.listing.organizationId !== input.organizationId) {
				return { ok: false, reason: 'no_place' };
			}
			const place = opened.value;
			if (input.threadId) {
				const replied = await place.reply(input.threadId, { body: input.body }, input.action);
				return placeAnswer(replied, (value) => ({
					threadId: value.post.threadId,
					postId: value.post.postId,
					receiptId: value.receipt.id
				}));
			}
			const started = await place.startThread(
				{ title: input.title, body: input.body },
				input.action
			);
			return placeAnswer(started, (value) => ({
				threadId: value.thread.threadId,
				postId: value.post.postId,
				receiptId: value.receipt.id
			}));
		},
		async readThread(input) {
			const opened = await openAsAgent(input);
			if (!opened.ok) return opened;
			const place = opened.value;
			const read = await place.thread(input.threadId, null, input.limit, input.after);
			return placeAnswer(read, (value) => ({
				label: place.listing.slug,
				thread: value.thread,
				posts: value.posts.items,
				more: value.posts.next !== null
			}));
		},
		async listThreads(input) {
			const opened = await openAsAgent(input);
			if (!opened.ok) return opened;
			const place = opened.value;
			const page = await place.threads(input.cursor, input.limit);
			return {
				ok: true,
				value: { label: place.listing.slug, threads: page.items, cursor: page.next }
			};
		}
	};

	/** A forum of the agent's own organisation, opened as the agent (recall R2's reads). */
	async function openAsAgent(input: {
		readonly organizationId: string;
		readonly agentId: string;
		readonly placeId: string;
	}): Promise<PlaceAnswer<OpenedPlace>> {
		const opened = await places.open(
			{ organizationId: input.organizationId, actor: `agent:${input.agentId}` },
			input.placeId
		);
		if (!opened.ok) return placeAnswer(opened, () => null as never);
		// As for a post: an agent reads only its own organisation's places, never another's public one.
		if (opened.value.listing.organizationId !== input.organizationId) {
			return { ok: false, reason: 'no_place' };
		}
		return { ok: true, value: opened.value };
	}
}

/**
 * Membership for the authority re-check, on the D1 primary (`first-primary`): one member row, so
 * neither KV lag nor replica lag can let a removed member's request run (stage 6 decision 13). For
 * mail (stage 7), the sender's address is checked against the members' verified addresses on the
 * same primary, never through the KV copy `organisationOwners` reads, which can lag by a minute.
 */
export function membershipsFor(primary: D1Database | D1DatabaseSession): Memberships {
	const members = createMembershipReader(primary);
	return {
		roleOf: (organizationId, userId) => members.roleOf(organizationId, userId),
		isMemberAddress: (organizationId, email) => members.isVerifiedMember(organizationId, email)
	};
}

/** An admin may approve: `agent: manage` (stage 6 decision 2). */
export function mayApprove(role: string): boolean {
	return isOrganisationRole(role) && roleHasPermission(role, { agent: ['manage'] });
}

/** The consumer's ports from the Worker's bindings. `primary` is a `first-primary` D1 session. */
export function turnPortsFor(env: Env, primary: D1Database | D1DatabaseSession): TurnPorts {
	const thinking = thinkingFor(env);
	return {
		homes: turnHomesFor(env),
		think: (input) => thinking.think(input),
		places: turnPlacesFor(env),
		memberships: membershipsFor(primary),
		mayApprove,
		meters: metersFor(env),
		now: () => new Date()
	};
}
