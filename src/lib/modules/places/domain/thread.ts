import { InvalidPostError } from './errors';
import { placeRules, type ActorKey } from './place';

// A forum's shape: a place holds threads, a thread holds posts in the order the place received
// them. A post may reply to an earlier post in the same thread, which is how a conversation
// branches without the place imposing a tree. Posts are append-only in this stage: no edits, no
// deletes, so a receipt's content hash always still matches what it points at.

export interface Thread {
	readonly threadId: string;
	readonly title: string;
	readonly author: ActorKey;
	readonly createdAt: Date;
	readonly lastPostAt: Date;
	readonly postCount: number;
	/** The post that opened the thread. */
	readonly openingPostId: string;
}

export interface Post {
	readonly postId: string;
	readonly threadId: string;
	/** Place-wide, strictly increasing: the order the place received posts in. */
	readonly seq: number;
	/** The post this one answers, in the same thread. Null for the opening post or a plain reply. */
	readonly replyTo: string | null;
	readonly author: ActorKey;
	readonly body: string;
	readonly contentHash: string;
	readonly createdAt: Date;
}

/**
 * A keyset page. `next` is an opaque cursor for the following page, or null at the end. Callers
 * hand it back unchanged; only the home that issued it can read it.
 */
export interface Page<T> {
	readonly items: readonly T[];
	readonly next: string | null;
}

export interface ThreadDraft {
	readonly title: string;
	readonly body: string;
}

export interface PostDraft {
	readonly body: string;
	readonly replyTo: string | null;
}

function parseBody(raw: string): string {
	const body = raw.trim();
	if (!body) throw new InvalidPostError('A post needs a body.');
	if (body.length > placeRules.bodyMax)
		throw new InvalidPostError(`A post is at most ${placeRules.bodyMax} characters.`);
	return body;
}

/** A thread title from a body: its first non-blank line, cut to the title limit. */
export function titleFrom(body: string): string {
	const line = body.split(/\r?\n/).find((text) => text.trim()) ?? '';
	return line.trim().slice(0, placeRules.threadTitleMax).trim();
}

/**
 * A missing title (`null` or absent) is taken from the body's first line, as for an agent's post;
 * a title given but blank is refused, as a person's form would be.
 */
export function parseThreadDraft(input: { title?: string | null; body: string }): ThreadDraft {
	const body = parseBody(input.body);
	const title = input.title == null ? titleFrom(body) : input.title.trim();
	if (!title) throw new InvalidPostError('A thread needs a title.');
	if (title.length > placeRules.threadTitleMax)
		throw new InvalidPostError(
			`A thread title is at most ${placeRules.threadTitleMax} characters.`
		);
	return { title, body };
}

export function parsePostDraft(input: { body: string; replyTo?: string | null }): PostDraft {
	const replyTo = input.replyTo?.trim() || null;
	return { body: parseBody(input.body), replyTo };
}
