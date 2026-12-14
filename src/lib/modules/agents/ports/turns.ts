import type { AgentAddress } from '../domain/agent';
import type { TurnOutcome } from '../domain/message';

/** One message the agent has to think about, with what it needs to know about itself. */
export interface Turn {
	readonly agentId: string;
	readonly agent: AgentAddress;
	readonly name: string;
	readonly purpose: string;
	readonly messageId: string;
	/** Canonical key of who wrote the message, e.g. `user:<id>`. */
	readonly author: string;
	readonly body: string;
	readonly receivedAt: Date;
	/** Rows the home wrote for this message before handing it on (the post, then delivery). */
	readonly homeRows: number;
}

/** An action an admin granted, to be run by whoever runs turns. */
export interface ActionTurn {
	readonly agentId: string;
	readonly actionId: string;
	/** Rows the grant wrote, then delivery. */
	readonly homeRows: number;
}

/**
 * Where a stored message goes to be answered. The home calls `begin` from its outbox once the
 * message and its receipt are written, so a turn is handed on at least once and never before the
 * message exists.
 *
 * - Return an outcome when it is known at once. The home settles the message with it straight away.
 *   (Under `bun run dev`, with no Queue, every message fails this way, saying why.)
 * - Return null when the answer comes later. The home marks the message `thinking`, and whoever took
 *   the turn settles it through the home's `settle` RPC. (Stage 6: the turns Queue; the consumer
 *   calls the model on the agent's key and settles.)
 * - Throw when the turn could not be handed on. The home keeps it and tries again.
 *
 * `begin` may see the same turn more than once. Settling is idempotent, so that is harmless.
 */
export interface Turns {
	begin(turn: Turn): Promise<TurnOutcome | null>;
	/**
	 * Hands on a granted action (agents stage 6). It is already recorded and `ready`; the consumer
	 * re-checks authority, runs it, and reports through the home's `complete` RPC. Throw when it
	 * could not be handed on: the home keeps it and tries again.
	 */
	act(action: ActionTurn): Promise<void>;
}
