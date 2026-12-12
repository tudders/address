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
 * profile changes to the directory, stored messages to `Turns`, and, once an interpreter is plugged
 * in, new items to be interpreted. An item is forgotten only after it was handed on, so delivery is
 * at-least-once; every receiver is idempotent. A failure throws, and the Durable Object's alarm
 * retries with backoff.
 */
export async function deliverOutbox(store: AgentStore, targets: OutboxTargets): Promise<void> {
	for (;;) {
		const batch = store.pending();
		if (batch.length === 0) break;
		for (const item of batch) {
			if (item.kind === 'listing') {
				await targets.directory.project(item.projection);
			} else if (item.kind === 'turn') {
				await beginTurn(store, targets, item.messageId, item.rows);
			} else {
				await handOnAction(store, targets, item.actionId, item.rows);
			}
			store.delivered(item.id);
		}
	}
	if (targets.interpreter) await interpretPending(store, targets.interpreter);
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
 * Marks the message `thinking`, then hands it on with the rows the home wrote for it: the post, the
 * status change, and the outbox row deleted once it is handed on. A hand-on that throws leaves the
 * message thinking and the item in the outbox, to try again.
 */
async function beginTurn(
	store: AgentStore,
	targets: OutboxTargets,
	messageId: string,
	postRows: number
) {
	if (!store.turnFor(messageId)) return; // already settled by an earlier delivery
	const before = store.rowsWritten;
	store.markThinking(messageId);
	const turn = store.turnFor(messageId, postRows + (store.rowsWritten - before) + 1);
	if (!turn) return;
	const outcome = await targets.turns.begin(turn);
	if (outcome) await store.settle(messageId, outcome, targets.now());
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
