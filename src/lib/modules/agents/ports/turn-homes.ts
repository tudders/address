import type { Action, ActionOutcome } from '../domain/action';
import type { Approval } from '../domain/approval';
import type { TurnOutcome, Message, MessageAnswering } from '../domain/message';
import type { Gate } from '../domain/policy';
import type { ResolvedProposal } from '../domain/proposal';
import type { Receipt } from '../domain/receipt';
import type { HomeMeter, Initiator, TurnChannel, TurnContext } from '../domain/turn';

// The home as the turns consumer sees it (agents stage 6). Internal: addressed by the agent id the
// consumer read off the Queue, never by an owner, and never reachable from a route a person calls.
// Every call is one read or one transaction in the home, and every write is idempotent, so a
// redelivered Queue message is harmless. An unborn home answers null to every call.

/** A granted action, for the consumer to run. */
export interface ActionContext {
	readonly action: Action;
	readonly approval: Approval | null;
	readonly agent: TurnContext['agent'];
	/** Who asked, read just now: a hook's `revoked` is the home's own record (stage 7). */
	readonly initiator: Initiator;
	/** The channel of the action's root, for the meters. */
	readonly channel: TurnChannel;
}

/** What `propose` recorded. `reply` is written only when the action waits for an admin. */
export interface Proposed {
	readonly action: Action;
	readonly gate: Gate;
	readonly approval: Approval | null;
	readonly reply: Message | null;
	readonly meter: HomeMeter;
}

/** What `complete` recorded. `reply` is null only for an action an admin revoked. */
export interface Completed {
	readonly action: Action;
	readonly receipt: Receipt;
	readonly reply: Message | null;
	readonly meter: HomeMeter;
}

/** The owner's message after settling, and the agent's reply if the outcome was an answer. */
export interface Settled {
	readonly message: Message;
	readonly reply: Message | null;
	readonly meter: HomeMeter;
}

/**
 * One batch of a reply being written (agents stage 8), relayed from the consumer to the home's live
 * sockets as a `token` frame. A preview: never parsed, stored, or acted on.
 */
export interface StreamChunk {
	/** The turn root's id. */
	readonly causeId: string;
	/** From `TurnContext.answering`, unchanged. */
	readonly answering: MessageAnswering | null;
	/** 1-based; a higher attempt replaces the preview. */
	readonly attempt: number;
	/** 0-based, per attempt. */
	readonly seq: number;
	/** At most `liveRules.tokenTextMax` characters. */
	readonly text: string;
}

export interface TurnHomes {
	/**
	 * What the turn reads, whether it is tainted, and any action already proposed for the message.
	 * `messageId` names the turn root: a member's chat message, or an arrival that starts a turn
	 * (stage 7). Null when there is nothing to answer: the root is settled, unknown, or the agent's
	 * own, or the item is not a turn root.
	 * Reads only. With the Queue `attempt` (stage 9), it also takes the turn for that delivery: a
	 * duplicate delivery at the same or an earlier attempt, while one runs, gets null, so a message
	 * the watermark sent twice is thought about once.
	 */
	turnContext(agentId: string, messageId: string, attempt?: number): Promise<TurnContext | null>;
	actionContext(agentId: string, actionId: string): Promise<ActionContext | null>;
	/**
	 * Records the turn's proposed action before dispatch. `tainted` is ORed with the home's own
	 * reading. Unique per message: a second call returns the first action. Null when the message is
	 * unknown or settled with no action.
	 */
	propose(
		agentId: string,
		messageId: string,
		proposals: readonly ResolvedProposal[],
		tainted: boolean
	): Promise<Proposed | null>;
	/** Records what the place answered, once. Null for an unknown action or one awaiting approval. */
	complete(
		agentId: string,
		actionId: string,
		outcome: ActionOutcome,
		say: string
	): Promise<Completed | null>;
	/** A plain reply, a refusal, or a failure. Idempotent. */
	settle(agentId: string, messageId: string, outcome: TurnOutcome): Promise<Settled | null>;
	/**
	 * Sends one batch of a reply being written to the home's live sockets (agents stage 8). Runs no
	 * SQL and writes no row. `watching` is how many sockets it was sent to: at 0 the relay stops.
	 */
	stream(agentId: string, chunk: StreamChunk): Promise<{ watching: number }>;
}
