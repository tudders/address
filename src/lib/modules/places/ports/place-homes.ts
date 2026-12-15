import type { ActorKey, PlaceProfile, Slug, Visibility } from '../domain/place';
import type { PlaceReceipt } from '../domain/receipt';
import type { Page, Post, Thread } from '../domain/thread';

/**
 * A caller's action, committed by the place with its result (agents stage 6, the retry rule). The
 * same actor sending the same id and hash gets the first result back; the same id with another hash
 * is a `conflict` and writes nothing; a deliberate second action carries a new id. `inputHash` is
 * the caller's hash of the input it agreed; the place compares it, never recomputes it.
 */
export interface PlaceAction {
	readonly id: string;
	readonly inputHash: string;
}

export interface PlaceOpening {
	readonly placeId: string;
	/** The optional label. Null: the place is reached by its id only. */
	readonly slug: Slug | null;
	readonly title: string;
	readonly description: string;
	readonly visibility: Visibility;
	readonly actor: ActorKey;
	readonly at: Date;
	readonly action?: PlaceAction;
}

export interface ThreadStart {
	readonly threadId: string;
	readonly postId: string;
	readonly title: string;
	readonly body: string;
	readonly author: ActorKey;
	readonly at: Date;
	readonly action?: PlaceAction;
}

export interface Reply {
	readonly postId: string;
	readonly threadId: string;
	readonly replyTo: string | null;
	readonly body: string;
	readonly author: ActorKey;
	readonly at: Date;
	readonly action?: PlaceAction;
}

/** The action id is already committed with another input hash. Nothing was written. */
export type ActionConflict = { readonly ok: false; readonly reason: 'conflict' };

/**
 * Results cross a Durable Object RPC boundary, where thrown error classes do not survive. Expected
 * refusals are therefore values, not exceptions; only the unexpected throws.
 */
export type OpenResult = { readonly ok: true; readonly receipt: PlaceReceipt } | ActionConflict;

export type ThreadStartResult =
	| {
			readonly ok: true;
			readonly thread: Thread;
			readonly post: Post;
			readonly receipts: readonly PlaceReceipt[];
	  }
	| ActionConflict;

export type ReplyResult =
	| { readonly ok: true; readonly post: Post; readonly receipt: PlaceReceipt }
	| { readonly ok: false; readonly reason: 'no_thread' | 'no_parent' | 'conflict' };

/** Every place's home: one Durable Object per place, addressed by place id. */
export interface PlaceHomes {
	/**
	 * Opens the home and records its `create` receipt. Idempotent for the same place id: a retry
	 * answers with the first `create` receipt. With an action, the receipt carries it.
	 */
	open(opening: PlaceOpening): Promise<OpenResult>;
	profile(placeId: string): Promise<PlaceProfile | null>;
	/** Most recently active first. */
	threads(placeId: string, cursor: string | null, limit: number): Promise<Page<Thread>>;
	/**
	 * The thread and its posts in the order received. Null when the thread does not exist. `after`
	 * (recall R2, an agent reading a thread again): only posts past that sequence.
	 */
	thread(
		placeId: string,
		threadId: string,
		cursor: string | null,
		limit: number,
		after?: number | null
	): Promise<{ thread: Thread; posts: Page<Post> } | null>;
	/**
	 * Creates the thread and its opening post atomically, with one `create` receipt for the thread
	 * and one `post` receipt for the opening post caused by it. With an action, the `post` receipt
	 * carries it, and a retry answers with the thread and post it first made.
	 */
	startThread(placeId: string, start: ThreadStart): Promise<ThreadStartResult>;
	/** With an action, a retry answers with the post it first made. */
	reply(placeId: string, reply: Reply): Promise<ReplyResult>;
	/** Newest first. */
	receipts(placeId: string, limit: number): Promise<readonly PlaceReceipt[]>;
}
