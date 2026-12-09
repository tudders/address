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
}

/**
 * Where a stored message goes to be answered. The home calls `begin` from its outbox once the
 * message and its receipt are written, so a turn is handed on at least once and never before the
 * message exists.
 *
 * - Return an outcome when it is known at once. The home settles the message with it straight away.
 *   (Stage 2's placeholder answers "received" this way.)
 * - Return null when the answer comes later. The home marks the message `thinking`, and whoever took
 *   the turn settles it through the home's `settle` RPC. (Step 4: a Queue producer here; the
 *   consumer calls the model on the owner's key and settles.)
 * - Throw when the turn could not be handed on. The home keeps it and tries again.
 *
 * `begin` may see the same turn more than once. Settling is idempotent, so that is harmless.
 */
export interface Turns {
	begin(turn: Turn): Promise<TurnOutcome | null>;
}
