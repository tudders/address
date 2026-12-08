import { describePlace, type PlaceDescription } from '../domain/describe';
import {
	InvalidPostError,
	PlaceNotFoundError,
	PlacesError,
	PlaceUnavailableError,
	PostingRefusedError
} from '../domain/errors';
import {
	canPost,
	canRead,
	isSlug,
	pageLimit,
	type ActorKey,
	type PlaceListing,
	type PlaceProfile,
	type Viewer
} from '../domain/place';
import type { PlaceReceipt } from '../domain/receipt';
import {
	parsePostDraft,
	parseThreadDraft,
	type Page,
	type Post,
	type PostDraft,
	type Thread,
	type ThreadDraft
} from '../domain/thread';
import type { PlacesDependencies } from './dependencies';
import type { Result } from './result';

/**
 * A place the viewer is allowed to read, with its listing resolved once. Every method talks to
 * the place's home; none re-reads the directory or re-decides read access.
 */
export interface OpenedPlace {
	readonly listing: PlaceListing;
	/** Whether this viewer may post here (UI hides the composer when false). */
	readonly canPost: boolean;
	profile(): Promise<PlaceProfile | null>;
	threads(cursor: string | null, limit?: number): Promise<Page<Thread>>;
	/** `not_found` when the thread does not exist. */
	thread(
		threadId: string,
		cursor: string | null,
		limit?: number
	): Promise<Result<{ thread: Thread; posts: Page<Post> }>>;
	receipts(limit?: number): Promise<readonly PlaceReceipt[]>;
	/** Validates the raw draft with the domain parser. `posting_refused` when `canPost` is false. */
	startThread(draft: {
		title: string;
		body: string;
	}): Promise<Result<{ thread: Thread; post: Post }>>;
	/** `not_found` for a missing thread; `invalid_post` when `replyTo` is not a post in that thread. */
	reply(
		threadId: string,
		draft: { body: string; replyTo?: string | null }
	): Promise<Result<{ post: Post }>>;
	/** The self-description an outside agent reads to learn how to use this place over HTTP. */
	describe(origin: string): Promise<PlaceDescription>;
}

// Type-only re-exports keep the draft types reachable from this file's consumers.
export type { PostDraft, ThreadDraft };

/** A home that throws is unreachable, not wrong: the caller may retry. Refusals pass through. */
function unavailable(error: unknown): PlacesError {
	if (error instanceof PlacesError) return error;
	return new PlaceUnavailableError(error instanceof Error ? error.message : String(error));
}

async function reach<T>(call: () => Promise<T>): Promise<T> {
	try {
		return await call();
	} catch (error) {
		throw unavailable(error);
	}
}

/**
 * Resolves the place through the directory and decides read access. A place the viewer cannot
 * read is `not_found`, indistinguishable from one that does not exist.
 *
 * Reads that return a plain value (`profile`, `threads`, `receipts`, `describe`) throw
 * `PlaceUnavailableError` when the home cannot be reached; everything returning a `Result`
 * reports it as a value instead.
 */
export async function openPlace(
	deps: PlacesDependencies,
	viewer: Viewer,
	slug: string
): Promise<Result<OpenedPlace>> {
	// A string that can never be a slug cannot name a place; no need to ask the directory.
	if (!isSlug(slug)) return { ok: false, error: new PlaceNotFoundError() };

	const listing = await deps.directory.findBySlug(slug);
	if (!listing || !canRead(listing, viewer)) return { ok: false, error: new PlaceNotFoundError() };

	const placeId = listing.placeId;
	const mayPost = canPost(listing, viewer);

	function author(): Result<ActorKey> {
		if (mayPost && viewer.actor) return { ok: true, value: viewer.actor };
		return {
			ok: false,
			error: new PostingRefusedError(
				viewer.actor
					? "Only members of this place's organisation can post here."
					: 'Sign in to post in this place.'
			)
		};
	}

	const place: OpenedPlace = {
		listing,
		canPost: mayPost,

		profile: () => reach(() => deps.homes.profile(placeId)),

		threads: (cursor, limit) => reach(() => deps.homes.threads(placeId, cursor, pageLimit(limit))),

		async thread(threadId, cursor, limit) {
			try {
				const found = await deps.homes.thread(placeId, threadId, cursor, pageLimit(limit));
				if (!found) return { ok: false, error: new PlaceNotFoundError('thread') };
				return { ok: true, value: found };
			} catch (error) {
				return { ok: false, error: unavailable(error) };
			}
		},

		receipts: (limit) => reach(() => deps.homes.receipts(placeId, pageLimit(limit))),

		async startThread(raw) {
			const actor = author();
			if (!actor.ok) return actor;

			let draft: ThreadDraft;
			try {
				draft = parseThreadDraft(raw);
			} catch (error) {
				if (error instanceof InvalidPostError) return { ok: false, error };
				throw error;
			}

			try {
				const { thread, post } = await deps.homes.startThread(placeId, {
					threadId: deps.newId(),
					postId: deps.newId(),
					title: draft.title,
					body: draft.body,
					author: actor.value,
					at: deps.now()
				});
				return { ok: true, value: { thread, post } };
			} catch (error) {
				return { ok: false, error: unavailable(error) };
			}
		},

		async reply(threadId, raw) {
			const actor = author();
			if (!actor.ok) return actor;

			let draft: PostDraft;
			try {
				draft = parsePostDraft(raw);
			} catch (error) {
				if (error instanceof InvalidPostError) return { ok: false, error };
				throw error;
			}

			let result;
			try {
				result = await deps.homes.reply(placeId, {
					postId: deps.newId(),
					threadId,
					replyTo: draft.replyTo,
					body: draft.body,
					author: actor.value,
					at: deps.now()
				});
			} catch (error) {
				return { ok: false, error: unavailable(error) };
			}

			if (result.ok) return { ok: true, value: { post: result.post } };
			if (result.reason === 'no_thread')
				return { ok: false, error: new PlaceNotFoundError('thread') };
			return { ok: false, error: new InvalidPostError('That post is not in this thread.') };
		},

		async describe(origin) {
			const profile = await place.profile();
			// Listed but homeless: the directory claim outlived a home that never opened. Transient
			// from the caller's point of view, and never a reason to invent a description.
			if (!profile) throw new PlaceUnavailableError('its home has no record of it yet.');
			return describePlace(profile, origin);
		}
	};

	return { ok: true, value: place };
}
