import { extractionPolicy, recallRules } from '../../domain/recall';
import type { AgentDirectory } from '../../ports/agent-directory';
import type { Interpreter } from '../../ports/interpreter';
import type { Turns } from '../../ports/turns';
import type { AgentStore } from './agent-store';
import { handOnDue, subjectOf } from './recall-store';

export interface OutboxTargets {
	readonly directory: Pick<AgentDirectory, 'project'>;
	readonly turns: Turns;
	/** The interpret seam. Null until extraction exists: new items then simply wait, at no cost. */
	readonly interpreter?: Interpreter | null;
	/**
	 * How long the oldest item past `interpreted_through` waits for a full batch before a short one
	 * is handed on (recall R1). `recallRules.handOnDelayMs` unless a test sets it; 0 hands on at once.
	 */
	readonly handOnDelayMs?: number;
	readonly now: () => Date;
}

/**
 * Hands on everything the home still owes the world, oldest first, until nothing is left:
 * profile changes to the directory and granted actions to `Turns` (the outbox), then stored
 * messages to `Turns` (the turn watermark), then arrivals that start turns (the arrival watermark,
 * stage 7), and, once an interpreter is plugged in, new items to be interpreted, a full batch at a
 * time or once the oldest has waited `handOnDelayMs` (recall R1). Nothing is forgotten until it
 * was handed on, so delivery is at-least-once; every receiver is idempotent. A failure throws, and
 * the Durable Object's alarm retries with backoff.
 *
 * Answers when the alarm is next due for the interpret seam (epoch ms), or null when nothing waits.
 */
export async function deliverOutbox(
	store: AgentStore,
	targets: OutboxTargets
): Promise<number | null> {
	for (;;) {
		const batch = store.pending();
		if (batch.length === 0) break;
		for (const item of batch) {
			if (item.kind === 'listing') {
				await targets.directory.project(item.projection);
			} else if (item.kind === 'turn') {
				// Written before home migration 8: delivered once, here, before the watermark pass,
				// which then finds the message no longer `delivered` and skips it.
				await beginTurn(store, targets, item.messageId, item.rows);
			} else {
				await handOnAction(store, targets, item.actionId, item.rows);
			}
			store.delivered(item.id);
		}
	}
	await handOnTurns(store, targets);
	await handOnArrivals(store, targets);
	if (!targets.interpreter) return null;
	const now = targets.now().getTime();
	const next = await interpretPending(
		store,
		targets.interpreter,
		now,
		targets.handOnDelayMs ?? recallRules.handOnDelayMs
	);
	// The backlog (recall R2, decision 14) only when no new batch is due now.
	if (next !== null && next <= now) return next;
	const backlog = await handOnBacklog(store, targets.interpreter, now);
	const dues = [next, backlog].filter((due): due is number => due !== null);
	return dues.length > 0 ? Math.min(...dues) : null;
}

/**
 * The turn watermark (stage 9): every member's chat message past the position that is still
 * `delivered`, oldest first, each handed on once. A throw stops the pass where it is, so the
 * message stays `delivered` and the platform's retry of the alarm sends it.
 */
async function handOnTurns(store: AgentStore, targets: OutboxTargets): Promise<void> {
	const page = 50;
	for (;;) {
		const rows = store.turnsPending(page);
		for (const row of rows) {
			if (row.starts) await beginTurn(store, targets, row.id, store.takePostRows(row.id));
			store.passedTurn(row.n);
		}
		if (rows.length < page) return;
	}
}

/**
 * The arrival watermark (stage 7): every item past the position, oldest first, and each arrival
 * still `delivered` (owner mail, a delivery to an `instruction` hook under its cap) handed on once,
 * as chat is: send first, mark second. Chat items are passed over (the turn watermark hands them on),
 * so the position moves past them too and the next pass reads only what is new. It reads rows and
 * writes none but the marks, so stranger mail costs reads only. A throw stops the pass where it is,
 * and the alarm's retry sends it.
 */
async function handOnArrivals(store: AgentStore, targets: OutboxTargets): Promise<void> {
	const page = 50;
	for (;;) {
		const rows = store.arrivalsPending(targets.now(), page);
		for (const row of rows) {
			if (row.starts) await beginTurn(store, targets, row.id, store.takeArriveRows(row.id));
			store.passedArrival(row.n);
		}
		if (rows.length < page) return;
	}
}

/**
 * Every item past the watermark, in batches of `recallRules.batch`; the watermark moves only once a
 * batch is accepted (recall R1). A short batch waits until its oldest item has waited `delayMs`, so
 * a conversation is handed on twenty items at a time rather than one message at a time (each batch
 * costs its hand-on mark and its write-back, whatever its size); the answer is when that will be.
 * A batch with nothing the policy extracts (only the agent's plain replies and `content`) is not
 * sent while every earlier batch is written back: the home passes over it itself, moving
 * `extracted_through` with no Queue message. While one is still out it is sent like any other, so
 * the write-backs keep `extracted_through` contiguous.
 */
async function interpretPending(
	store: AgentStore,
	interpreter: Interpreter,
	now: number,
	delayMs: number
): Promise<number | null> {
	const profile = store.profile();
	if (!profile) return null;
	// Recall off (recall R2): nothing is handed on, and the watermarks stay where they are, so
	// turning it on again resumes from them.
	const settings = store.recallSettings();
	if (!settings.on) return null;
	const version = store.extractorVersion();
	for (;;) {
		const items = store.uninterpreted(recallRules.batch);
		if (items.length === 0) return null;
		const due = handOnDue(items, delayMs);
		if (due > now) return due;
		const range = { from: items[0].n, to: items[items.length - 1].n };
		const extractable = items.some(
			(item) => extractionPolicy(subjectOf(rowOf(item)), settings).extract
		);
		if (!extractable && store.extractionCaughtUp()) {
			store.interpreted(range.to, range);
			continue;
		}
		await interpreter.interpret({
			agentId: profile.agentId,
			agent: profile.address,
			items,
			version
		});
		store.interpreted(range.to);
	}
}

/** An item as the policy reads it from its stored row. */
function rowOf(item: { n: number; trust: string; channel: string; meta: unknown }) {
	return {
		n: item.n,
		trust: item.trust,
		channel: item.channel,
		meta: item.meta ? JSON.stringify(item.meta) : null
	};
}

/** Backlog ranges the alarm may pass over (nothing to extract) in one pass, before it stops. */
const backlogPassesMax = 50;

/**
 * The backlog (recall R2, decision 14), after new items: one gap (a range R1 left stalled past
 * `recall_since`, re-handed newest first, once a day) or, with history on, one history batch, the
 * items just below what was written back. Never more than one out at a time: the next is handed when
 * this one is written back or refused (the home re-arms the alarm then). A history range with
 * nothing to extract is passed over without a Queue message. While history's items are still being
 * counted, one page is counted per pass. Answers when to look again, or null.
 */
async function handOnBacklog(
	store: AgentStore,
	interpreter: Interpreter,
	now: number
): Promise<number | null> {
	const profile = store.profile();
	if (!profile) return null;
	const settings = store.recallSettings();
	let counted = false;
	for (let pass = 0; pass < backlogPassesMax; pass++) {
		const step = store.backlogStep(now);
		if (step.count && !counted) {
			store.countBacklog();
			counted = true;
			continue;
		}
		if (step.kind === 'none') return step.count ? now : step.due;
		const items = store.itemsBetween(step.from, step.to);
		const extractable = items.some(
			(item) => extractionPolicy(subjectOf(rowOf(item)), settings).extract
		);
		if (step.kind === 'history' && !extractable) {
			store.passBacklog(step);
			continue;
		}
		if (items.length === 0) {
			if (step.kind === 'history') store.passBacklog(step);
			else store.backlogHanded(step, now);
			continue;
		}
		await interpreter.interpret({
			agentId: profile.agentId,
			agent: profile.address,
			items,
			version: store.extractorVersion(),
			range: step.kind
		});
		store.backlogHanded(step, now);
		return step.count ? now : null;
	}
	return now;
}

/**
 * Hands the message on with the rows its post wrote, then marks it `thinking`: send first, mark
 * second (stage 9). A crash between the two leaves it `delivered`, so it is sent again, which the
 * consumer treats as a redelivery. A send that throws leaves it `delivered` too. The rows the mark
 * writes reach the meter through the first `turnContext`. An answer known at once (the placeholder
 * under `bun run dev`) settles the message straight from `delivered`.
 */
async function beginTurn(
	store: AgentStore,
	targets: OutboxTargets,
	messageId: string,
	postRows: number
) {
	const turn = store.turnFor(messageId, postRows);
	if (!turn) return; // already settled by an earlier delivery
	const outcome = await targets.turns.begin(turn);
	if (outcome) await store.settle(messageId, outcome, targets.now());
	else store.markThinking(messageId);
}

/** A granted action, with the rows the grant wrote and the outbox row deleted once handed on. */
async function handOnAction(
	store: AgentStore,
	targets: OutboxTargets,
	actionId: string,
	grantRows: number
) {
	const context = store.actionContext(actionId);
	if (!context || context.action.status !== 'ready') return; // already run, or refused
	await targets.turns.act({ agentId: context.agent.id, actionId, homeRows: grantRows + 1 });
}
