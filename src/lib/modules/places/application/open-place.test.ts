import { describe, expect, it } from 'vitest';

import { openPlace } from './open-place';
import {
	InvalidPostError,
	PlaceNotFoundError,
	PlaceUnavailableError,
	PostingRefusedError
} from '../domain/errors';
import { placeRules, type PlaceListing, type PlaceProfile, type Viewer } from '../domain/place';
import type { PlaceReceipt } from '../domain/receipt';
import type { Post, Thread } from '../domain/thread';
import type { PlaceDirectory } from '../ports/place-directory';
import type { PlaceHomes } from '../ports/place-homes';
import type { PlacesDependencies } from './dependencies';

const at = new Date('2026-12-08T10:00:00Z');

function listing(overrides: Partial<PlaceListing> = {}): PlaceListing {
	return {
		placeId: 'place-garden',
		slug: 'garden-club',
		address: 'place:garden-club',
		title: 'Garden club',
		description: 'Seeds, soil, and swaps.',
		visibility: 'public',
		organizationId: 'org-a',
		createdBy: 'user:owner',
		createdAt: at,
		...overrides
	};
}

function memoryDirectory(listings: PlaceListing[]): PlaceDirectory {
	return {
		async claim() {
			return 'claimed';
		},
		async release() {},
		async findBySlug(slug) {
			return listings.find((entry) => entry.slug === slug) ?? null;
		},
		async listForOrganisation(organizationId) {
			return listings.filter((entry) => entry.organizationId === organizationId);
		},
		async listPublic() {
			return { items: listings.filter((entry) => entry.visibility === 'public'), next: null };
		}
	};
}

interface HomeCalls {
	threads: { placeId: string; limit: number }[];
	receipts: { placeId: string; limit: number }[];
}

/** One in-memory home per place id, just faithful enough to exercise the use case. */
function memoryHomes(options: { unreachable?: boolean; homeless?: boolean } = {}) {
	const threads: Thread[] = [];
	const posts: Post[] = [];
	const calls: HomeCalls = { threads: [], receipts: [] };
	let seq = 0;

	const guard = () => {
		if (options.unreachable) throw new Error('object unreachable');
	};

	const homes: PlaceHomes = {
		async open() {
			throw new Error('not used');
		},
		async profile(placeId) {
			guard();
			if (options.homeless) return null;
			return {
				placeId,
				slug: 'garden-club',
				address: 'place:garden-club',
				type: 'genesis.collection',
				title: 'Garden club',
				description: 'Seeds, soil, and swaps.',
				visibility: 'public',
				version: 1,
				createdBy: 'user:owner',
				createdAt: at,
				threadCount: threads.length,
				postCount: posts.length,
				lastPostAt: posts.at(-1)?.createdAt ?? null
			} satisfies PlaceProfile;
		},
		async threads(placeId, _cursor, limit) {
			guard();
			calls.threads.push({ placeId, limit });
			return { items: threads.slice(0, limit), next: null };
		},
		async thread(_placeId, threadId, _cursor, limit) {
			guard();
			const thread = threads.find((entry) => entry.threadId === threadId);
			if (!thread) return null;
			return {
				thread,
				posts: {
					items: posts.filter((post) => post.threadId === threadId).slice(0, limit),
					next: null
				}
			};
		},
		async startThread(_placeId, start) {
			guard();
			const post: Post = {
				postId: start.postId,
				threadId: start.threadId,
				seq: ++seq,
				replyTo: null,
				author: start.author,
				body: start.body,
				contentHash: 'sha256:test',
				createdAt: start.at
			};
			const thread: Thread = {
				threadId: start.threadId,
				title: start.title,
				author: start.author,
				createdAt: start.at,
				lastPostAt: start.at,
				postCount: 1,
				openingPostId: start.postId
			};
			threads.push(thread);
			posts.push(post);
			return { thread, post, receipts: [] };
		},
		async reply(_placeId, reply) {
			guard();
			if (!threads.some((thread) => thread.threadId === reply.threadId))
				return { ok: false, reason: 'no_thread' };
			if (
				reply.replyTo &&
				!posts.some((post) => post.postId === reply.replyTo && post.threadId === reply.threadId)
			)
				return { ok: false, reason: 'no_parent' };
			const post: Post = {
				postId: reply.postId,
				threadId: reply.threadId,
				seq: ++seq,
				replyTo: reply.replyTo,
				author: reply.author,
				body: reply.body,
				contentHash: 'sha256:test',
				createdAt: reply.at
			};
			posts.push(post);
			return { ok: true, post, receipt: {} as PlaceReceipt };
		},
		async receipts(placeId, limit) {
			guard();
			calls.receipts.push({ placeId, limit });
			return [];
		}
	};

	return { homes, threads, posts, calls };
}

function world(
	listings: PlaceListing[] = [listing()],
	home: ReturnType<typeof memoryHomes> = memoryHomes()
) {
	let next = 0;
	const deps = {
		directory: memoryDirectory(listings),
		homes: home.homes,
		newId: () => `id-${++next}`,
		now: () => at
	} satisfies PlacesDependencies;
	return { deps, home };
}

const member: Viewer = { organizationId: 'org-a', actor: 'user:member' };
const outsider: Viewer = { organizationId: 'org-b', actor: 'user:outsider' };
const signedOut: Viewer = { organizationId: null, actor: null };

async function open(deps: PlacesDependencies, viewer: Viewer, slug = 'garden-club') {
	const result = await openPlace(deps, viewer, slug);
	if (!result.ok) throw result.error;
	return result.value;
}

describe('opening a place', () => {
	it('is not found when no place has the slug', async () => {
		const { deps } = world();

		expect(await openPlace(deps, member, 'nowhere')).toEqual({
			ok: false,
			error: expect.any(PlaceNotFoundError)
		});
	});

	it('is not found for a string that can never be a slug', async () => {
		const { deps } = world();

		expect((await openPlace(deps, member, '../Garden')).ok).toBe(false);
	});

	it('hides an organisation-only place from another organisation and from the signed out', async () => {
		const { deps } = world([listing({ visibility: 'organisation' })]);

		for (const viewer of [outsider, signedOut]) {
			const result = await openPlace(deps, viewer, 'garden-club');
			expect(result).toEqual({ ok: false, error: expect.any(PlaceNotFoundError) });
		}
		expect((await openPlace(deps, member, 'garden-club')).ok).toBe(true);
	});

	it('lets anyone read a public place, signed in or not', async () => {
		const { deps } = world();

		for (const viewer of [member, outsider, signedOut]) {
			const place = await open(deps, viewer);
			expect(place.listing.slug).toBe('garden-club');
			expect(await place.threads(null)).toEqual({ items: [], next: null });
		}
	});

	it('clamps page sizes to what a read will return', async () => {
		const { deps, home } = world();
		const place = await open(deps, member);

		await place.threads(null, 10_000);
		await place.threads(null);
		await place.receipts(5);

		expect(home.calls.threads.map((call) => call.limit)).toEqual([
			placeRules.pageMax,
			placeRules.pageDefault
		]);
		expect(home.calls.receipts).toEqual([{ placeId: 'place-garden', limit: 5 }]);
	});

	it('describes itself from its profile, with hrefs on the origin it was reached at', async () => {
		const { deps } = world();
		const place = await open(deps, signedOut);

		const description = await place.describe('https://address.example');

		expect(description.address).toBe('place:garden-club');
		expect(description.operations[0].href).toBe('https://address.example/api/places/garden-club');
	});

	it('reports a homeless listing as unavailable rather than describing nothing', async () => {
		const { deps } = world([listing()], memoryHomes({ homeless: true }));
		const place = await open(deps, member);

		await expect(place.describe('https://address.example')).rejects.toBeInstanceOf(
			PlaceUnavailableError
		);
	});

	it('reports an unreachable home as unavailable', async () => {
		const { deps } = world([listing()], memoryHomes({ unreachable: true }));
		const place = await open(deps, member);

		await expect(place.threads(null)).rejects.toBeInstanceOf(PlaceUnavailableError);
		expect(await place.thread('t', null)).toEqual({
			ok: false,
			error: expect.any(PlaceUnavailableError)
		});
		expect(await place.startThread({ title: 'Hi', body: 'Hello' })).toEqual({
			ok: false,
			error: expect.any(PlaceUnavailableError)
		});
	});
});

describe('posting in a place', () => {
	it('starts a thread with its opening post, by the viewer, with fresh ids', async () => {
		const { deps } = world();
		const place = await open(deps, member);

		const result = await place.startThread({ title: '  Tomato blight ', body: ' Help! ' });

		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.value.thread).toMatchObject({
			threadId: 'id-1',
			title: 'Tomato blight',
			author: 'user:member',
			openingPostId: 'id-2'
		});
		expect(result.value.post).toMatchObject({ postId: 'id-2', body: 'Help!', createdAt: at });
	});

	it('refuses the signed out, and says to sign in', async () => {
		const { deps, home } = world();
		const place = await open(deps, signedOut);

		const result = await place.startThread({ title: 'Hi', body: 'Hello' });

		expect(place.canPost).toBe(false);
		expect(result).toEqual({ ok: false, error: expect.any(PostingRefusedError) });
		if (!result.ok) expect(result.error.message).toMatch(/sign in/i);
		expect(home.threads).toHaveLength(0);
	});

	it('lets an outsider post in a public place', async () => {
		const { deps } = world();
		const place = await open(deps, outsider);

		const result = await place.startThread({ title: 'Hi', body: 'Hello from org-b' });

		expect(place.canPost).toBe(true);
		expect(result.ok && result.value.post.author).toBe('user:outsider');
	});

	it('refuses an empty thread before reaching the home', async () => {
		const { deps, home } = world();
		const place = await open(deps, member);

		expect(await place.startThread({ title: ' ', body: 'Hello' })).toEqual({
			ok: false,
			error: expect.any(InvalidPostError)
		});
		expect(home.threads).toHaveLength(0);
	});

	it('replies in a thread, answering an earlier post', async () => {
		const { deps } = world();
		const place = await open(deps, member);
		const started = await place.startThread({ title: 'Seeds', body: 'Swap?' });
		if (!started.ok) throw started.error;

		const result = await place.reply(started.value.thread.threadId, {
			body: 'Yes please',
			replyTo: started.value.post.postId
		});

		expect(result.ok && result.value.post).toMatchObject({
			threadId: started.value.thread.threadId,
			replyTo: started.value.post.postId,
			author: 'user:member',
			body: 'Yes please'
		});
	});

	it('is not found when replying to a thread that does not exist', async () => {
		const { deps } = world();
		const place = await open(deps, member);

		const result = await place.reply('missing', { body: 'Hello?' });

		expect(result).toEqual({ ok: false, error: expect.any(PlaceNotFoundError) });
		if (!result.ok) expect(result.error.message).toMatch(/thread/);
	});

	it('refuses a reply to a post that is not in the thread', async () => {
		const { deps } = world();
		const place = await open(deps, member);
		const started = await place.startThread({ title: 'Seeds', body: 'Swap?' });
		if (!started.ok) throw started.error;

		const result = await place.reply(started.value.thread.threadId, {
			body: 'Yes',
			replyTo: 'elsewhere'
		});

		expect(result).toEqual({ ok: false, error: expect.any(InvalidPostError) });
		if (!result.ok) expect(result.error.message).toBe('That post is not in this thread.');
	});

	it('reads a thread back, and is not found for a missing one', async () => {
		const { deps } = world();
		const place = await open(deps, member);
		const started = await place.startThread({ title: 'Seeds', body: 'Swap?' });
		if (!started.ok) throw started.error;

		const read = await place.thread(started.value.thread.threadId, null);
		const missing = await place.thread('missing', null);

		expect(read.ok && read.value.posts.items).toHaveLength(1);
		expect(missing).toEqual({ ok: false, error: expect.any(PlaceNotFoundError) });
	});
});
