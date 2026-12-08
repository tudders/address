import type { ActorKey, PlaceProfile, Slug, Visibility } from '../domain/place';
import type { PlaceReceipt } from '../domain/receipt';
import type { Page, Post, Thread } from '../domain/thread';

export interface PlaceOpening {
	readonly placeId: string;
	readonly slug: Slug;
	readonly title: string;
	readonly description: string;
	readonly visibility: Visibility;
	readonly actor: ActorKey;
	readonly at: Date;
}

export interface ThreadStart {
	readonly threadId: string;
	readonly postId: string;
	readonly title: string;
	readonly body: string;
	readonly author: ActorKey;
	readonly at: Date;
}

export interface Reply {
	readonly postId: string;
	readonly threadId: string;
	readonly replyTo: string | null;
	readonly body: string;
	readonly author: ActorKey;
	readonly at: Date;
}

/**
 * Results cross a Durable Object RPC boundary, where thrown error classes do not survive. Expected
 * refusals are therefore values, not exceptions; only the unexpected throws.
 */
export type ReplyResult =
	| { readonly ok: true; readonly post: Post; readonly receipt: PlaceReceipt }
	| { readonly ok: false; readonly reason: 'no_thread' | 'no_parent' };

/** Every place's home: one Durable Object per place, addressed by place id. */
export interface PlaceHomes {
	/** Opens the home and records its `create` receipt. Idempotent for the same place id. */
	open(opening: PlaceOpening): Promise<PlaceReceipt>;
	profile(placeId: string): Promise<PlaceProfile | null>;
	/** Most recently active first. */
	threads(placeId: string, cursor: string | null, limit: number): Promise<Page<Thread>>;
	/** The thread and its posts in the order received. Null when the thread does not exist. */
	thread(
		placeId: string,
		threadId: string,
		cursor: string | null,
		limit: number
	): Promise<{ thread: Thread; posts: Page<Post> } | null>;
	/** Creates the thread and its opening post atomically, with one `create` receipt for the thread
	 * and one `post` receipt for the opening post caused by it. */
	startThread(
		placeId: string,
		start: ThreadStart
	): Promise<{ thread: Thread; post: Post; receipts: readonly PlaceReceipt[] }>;
	reply(placeId: string, reply: Reply): Promise<ReplyResult>;
	/** Newest first. */
	receipts(placeId: string, limit: number): Promise<readonly PlaceReceipt[]>;
}
