import type { AgentDirectory } from '../../ports/agent-directory';
import type { Interpreter } from '../../ports/interpreter';
import type { Turns } from '../../ports/turns';
import type { AgentStore } from './agent-store';

export interface OutboxTargets {
	readonly directory: Pick<AgentDirectory, 'project'>;
	readonly turns: Turns;
	/** The interpret seam. Null until extraction exists: new items then simply wait, at no cost. */
	readonly interpreter?: Interpreter | null;
	readonly now: () => Date;
}

/**
 * Hands on everything the home still owes the world, oldest first, until nothing is left:
 * profile changes to the directory and granted actions to `Turns` (the outbox), then stored
 * messages to `Turns` (the turn watermark), then arrivals that start turns (the arrival watermark,
 * stage 7), and, once an interpreter is plugged in, new items to be interpreted. Nothing is forgotten until it was handed on, so delivery is at-least-once; every
 * receiver is idempotent. A failure throws, and the Durable Object's alarm retries with backoff.
 */
export async function deliverOutbox(store: AgentStore, targets: OutboxTargets): Promise<void> {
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
	if (targets.interpreter) await interpretPending(store, targets.interpreter);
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

/** Every item past the watermark, in batches; the watermark moves only once a batch is accepted. */
async function interpretPending(store: AgentStore, interpreter: Interpreter): Promise<void> {
	const profile = store.profile();
	if (!profile) return;
	for (;;) {
		const items = store.uninterpreted();
		if (items.length === 0) return;
		await interpreter.interpret({ agentId: profile.agentId, agent: profile.address, items });
		store.interpreted(items[items.length - 1].n);
	}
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
