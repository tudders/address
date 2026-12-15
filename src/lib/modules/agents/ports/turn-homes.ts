import type { Action, ActionOutcome } from '../domain/action';
import type { Approval } from '../domain/approval';
import type { TurnOutcome, Message, MessageAnswering } from '../domain/message';
import type { Gate } from '../domain/policy';
import type { ResolvedProposal } from '../domain/proposal';
import type { Receipt } from '../domain/receipt';
import type { CitedRead, ReadPointerView, TurnRecall } from '../domain/recall';
import type { HomeMeter, Initiator, TurnChannel, TurnContext } from '../domain/turn';
import type { RecallCall, ToolAnswer } from '../domain/turn-tools';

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

/** What one recall call read (recall R2). */
export interface RecallMeter extends HomeMeter {
	/** The platform's `rowsRead` over the call's statements. */
	readonly rowsRead: number;
	/** Rows the answer returned. */
	readonly rows: number;
}

/** The home's answer to one recall call (recall R2). */
export interface RecallReply {
	readonly answer: ToolAnswer;
	/** The answer carries a content piece (`quoteOf`). */
	readonly tainted: boolean;
	readonly meter: RecallMeter;
}

/** A thread the turn read, for its pointer (recall R2). Never the posts' text. */
export interface ReadRecord {
	/** The turn root's item id. */
	readonly turn: string;
	/** `place:<id>`. */
	readonly place: string;
	readonly label: string | null;
	readonly thread: string;
	readonly fromVersion: number;
	readonly version: number;
	/** sha-256 of the posts read (ids, sequences, bodies), hex, first 32 characters. */
	readonly hash: string;
	/** Node keys, ≤ 2. One the home has no recall id for is dropped. */
	readonly topics: readonly string[];
	readonly at: Date;
}

export interface RecordedRead {
	readonly pointer: ReadPointerView;
	/** False when this turn already read this thread at this version: nothing written. */
	readonly written: boolean;
	readonly meter: HomeMeter;
}

/** What `settle` is told about the turn's loop (recall R2). */
export interface TurnNotes {
	/**
	 * The loop read outside content: a recall answer's content piece, a thread, or the web (a step
	 * with citations or searches). ORed with the home's own reading (its parts, and a read pointer
	 * written for this turn), so the reply is stored as a tainted `self` (ADR 0005 rule 5b).
	 */
	readonly tainted: boolean;
	/** Into the reply item's `meta.recall`; null when no recall tool was called. */
	readonly recall: TurnRecall | null;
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
	 * One recall call (recall R2): the answer, at most `turnToolRules.rows` rows, with what it read.
	 * Read-only: writes no row. Answered `recall_off` when the owner has recall off. `turnId` is the
	 * turn root's id.
	 */
	recall(agentId: string, turnId: string, call: RecallCall): Promise<RecallReply | null>;
	/**
	 * A thread the turn read (recall R2): its pointer (2 rows, 3 the first time a forum is named),
	 * its topics (1 row each), once per (turn, address, version). Writes nothing when recall is off.
	 * Publishes nothing.
	 */
	recordRead(agentId: string, read: ReadRecord): Promise<RecordedRead | null>;
	/**
	 * Records the turn's proposed action before dispatch. `tainted` is ORed with the home's own
	 * reading (and, recall R2, with "a read pointer exists for this turn"). Unique per message: a
	 * second call returns the first action. Null when the message is unknown or settled with no
	 * action. `extras` (recall R2): the reads the action cites, written in its insert (0 rows), and
	 * the turn's recall summary for a reply `propose` writes.
	 */
	propose(
		agentId: string,
		messageId: string,
		proposals: readonly ResolvedProposal[],
		tainted: boolean,
		extras?: { readonly cites: readonly CitedRead[]; readonly recall: TurnRecall | null }
	): Promise<Proposed | null>;
	/**
	 * Records what the place answered, once. Null for an unknown action or one awaiting approval.
	 * `recall` (R2) goes into the reply's `meta.recall`; the reply's taint is the action's.
	 */
	complete(
		agentId: string,
		actionId: string,
		outcome: ActionOutcome,
		say: string,
		recall?: TurnRecall | null
	): Promise<Completed | null>;
	/** A plain reply, a refusal, or a failure. Idempotent. `notes`: recall R2. */
	settle(
		agentId: string,
		messageId: string,
		outcome: TurnOutcome,
		notes?: TurnNotes | null
	): Promise<Settled | null>;
	/**
	 * Sends one batch of a reply being written to the home's live sockets (agents stage 8). Runs no
	 * SQL and writes no row. `watching` is how many sockets it was sent to: at 0 the relay stops.
	 */
	stream(agentId: string, chunk: StreamChunk): Promise<{ watching: number }>;
}
