import { describePlace, type PlaceDescription } from '../domain/describe';
import {
	ActionConflictError,
	InvalidPostError,
	PlaceNotFoundError,
	PlacesError,
	PlaceUnavailableError,
	PostingRefusedError
} from '../domain/errors';
import {
	canPost,
	canRead,
	pageLimit,
	placeRefOf,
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
import type { PlaceAction } from '../ports/place-homes';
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
	/**
	 * `not_found` when the thread does not exist. `after` (recall R2): only posts past that sequence,
	 * so an agent reading a thread again reads only what is new.
	 */
	thread(
		threadId: string,
		cursor: string | null,
		limit?: number,
		after?: number | null
	): Promise<Result<{ thread: Thread; posts: Page<Post> }>>;
	receipts(limit?: number): Promise<readonly PlaceReceipt[]>;
	/**
	 * Validates the raw draft with the domain parser. `posting_refused` when `canPost` is false. A
	 * null or absent title is taken from the body's first line. With an action, a retry answers
	 * with the thread and post it first made; the same id with another input is `conflict`.
	 */
	startThread(
		draft: { title?: string | null; body: string },
		action?: PlaceAction
	): Promise<Result<{ thread: Thread; post: Post; receipt: PlaceReceipt }>>;
	/**
	 * `not_found` for a missing thread; `invalid_post` when `replyTo` is not a post in that thread.
	 * With an action, a retry answers with the post it first made; another input is `conflict`.
	 */
	reply(
		threadId: string,
		draft: { body: string; replyTo?: string | null },
		action?: PlaceAction
	): Promise<Result<{ post: Post; receipt: PlaceReceipt }>>;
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
 * `ref` is a place id (bare or `place:<id>`), or a label: the viewer's organisation's place with
 * it, else the oldest public one. Callers that want the id URL compare `listing.placeId` to it.
 *
 * Reads that return a plain value (`profile`, `threads`, `receipts`, `describe`) throw
 * `PlaceUnavailableError` when the home cannot be reached; everything returning a `Result`
 * reports it as a value instead.
 */
export async function openPlace(
	deps: PlacesDependencies,
	viewer: Viewer,
	ref: string
): Promise<Result<OpenedPlace>> {
	// A string that can never name a place does not; no need to ask the directory.
	const named = placeRefOf(ref);
	if (!named) return { ok: false, error: new PlaceNotFoundError() };

	const listing =
		'placeId' in named
			? await deps.directory.findById(named.placeId)
			: await deps.directory.findBySlug(named.slug, viewer.organizationId);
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

		async thread(threadId, cursor, limit, after) {
			try {
				const found = await deps.homes.thread(
					placeId,
					threadId,
					cursor,
					pageLimit(limit),
					after ?? null
				);
				if (!found) return { ok: false, error: new PlaceNotFoundError('thread') };
				return { ok: true, value: found };
			} catch (error) {
				return { ok: false, error: unavailable(error) };
			}
		},

		receipts: (limit) => reach(() => deps.homes.receipts(placeId, pageLimit(limit))),

		async startThread(raw, action) {
			const actor = author();
			if (!actor.ok) return actor;

			let draft: ThreadDraft;
			try {
				draft = parseThreadDraft(raw);
			} catch (error) {
				if (error instanceof InvalidPostError) return { ok: false, error };
				throw error;
			}

			// Fresh ids every call: without an action, a second call is a second thread. With one,
			// the place answers a retry with the ids it first committed and ignores these.
			let started;
			try {
				started = await deps.homes.startThread(placeId, {
					threadId: deps.newId(),
					postId: deps.newId(),
					title: draft.title,
					body: draft.body,
					author: actor.value,
					at: deps.now(),
					action
				});
			} catch (error) {
				return { ok: false, error: unavailable(error) };
			}
			if (!started.ok) return { ok: false, error: new ActionConflictError() };
			const receipt = started.receipts.find((entry) => entry.verb === 'post');
			if (!receipt) return { ok: false, error: unavailable('the place kept no post receipt.') };
			return { ok: true, value: { thread: started.thread, post: started.post, receipt } };
		},

		async reply(threadId, raw, action) {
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
					at: deps.now(),
					action
				});
			} catch (error) {
				return { ok: false, error: unavailable(error) };
			}

			if (result.ok) return { ok: true, value: { post: result.post, receipt: result.receipt } };
			if (result.reason === 'conflict') return { ok: false, error: new ActionConflictError() };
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
