import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';

import { PlaceStore, type PlaceStorage } from './place-store';
import { ActionConflictError, PlaceUnavailableError } from '../../domain/errors';
import type { PlaceListing, Viewer } from '../../domain/place';
import type { PlaceDirectory } from '../../ports/place-directory';
import type { PlaceHomes } from '../../ports/place-homes';
import { createPlace } from '../../application/create-place';
import type { PlacesDependencies } from '../../application/dependencies';
import { openPlace } from '../../application/open-place';

// The retry rule end to end inside the module: the real use cases over real place stores (Node's
// SQLite standing in for Durable Object storage), with homes that can commit and then lose the
// acknowledgement, as a dropped RPC reply or a dead consumer would.

function memoryStorage(): PlaceStorage {
	const db = new DatabaseSync(':memory:');
	return {
		sql: {
			exec<T>(query: string, ...bindings: (string | number | null)[]) {
				const rows = db.prepare(query).all(...bindings) as T[];
				return { toArray: () => rows };
			}
		} as PlaceStorage['sql'],
		transactionSync(closure) {
			db.exec('BEGIN');
			try {
				const result = closure();
				db.exec('COMMIT');
				return result;
			} catch (error) {
				db.exec('ROLLBACK');
				throw error;
			}
		}
	};
}

/** Real stores, one per place id, born as `PlaceHome` births them. `dropNext` loses one reply. */
function storeHomes() {
	const stores = new Map<string, PlaceStore>();
	const state = { dropNext: false };
	const store = (placeId: string) => {
		let found = stores.get(placeId);
		if (!found) {
			found = new PlaceStore(memoryStorage());
			stores.set(placeId, found);
		}
		return found;
	};
	async function deliver<T>(result: Promise<T>): Promise<T> {
		const value = await result;
		if (state.dropNext) {
			state.dropNext = false;
			throw new Error('the acknowledgement was lost');
		}
		return value;
	}

	const homes: PlaceHomes = {
		open(opening) {
			const home = store(opening.placeId);
			if (!home.isBorn()) home.migrate();
			return deliver(home.open(opening));
		},
		profile: async (placeId) => (stores.get(placeId)?.isBorn() ? store(placeId).profile() : null),
		threads: async (placeId, cursor, limit) => store(placeId).threads(cursor, limit),
		thread: async (placeId, threadId, cursor, limit) =>
			store(placeId).thread(threadId, cursor, limit),
		startThread: (placeId, start) => deliver(store(placeId).startThread(start)),
		reply: (placeId, reply) => deliver(store(placeId).reply(reply)),
		receipts: async (placeId, limit) => store(placeId).receipts(limit)
	};
	return { homes, state, store };
}

function memoryDirectory(): PlaceDirectory {
	const listings: PlaceListing[] = [];
	return {
		async claim(listing) {
			if (listings.some((entry) => entry.placeId === listing.placeId)) return 'exists';
			if (
				listings.some(
					(entry) =>
						entry.slug !== null &&
						entry.slug === listing.slug &&
						entry.organizationId === listing.organizationId
				)
			)
				return 'taken';
			listings.push(listing);
			return 'claimed';
		},
		async release(placeId) {
			const index = listings.findIndex((entry) => entry.placeId === placeId);
			if (index >= 0) listings.splice(index, 1);
		},
		findById: async (placeId) => listings.find((entry) => entry.placeId === placeId) ?? null,
		findBySlug: async (slug, organizationId) =>
			listings.find((entry) => entry.slug === slug && entry.organizationId === organizationId) ??
			null,
		listForOrganisation: async (organizationId) =>
			listings.filter((entry) => entry.organizationId === organizationId),
		listPublic: async () => ({ items: [], next: null })
	};
}

const placeId = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const scout: Viewer = { organizationId: 'org-a', actor: 'agent:scout' };
const forumAction = { id: 'action-forum', inputHash: 'sha256:forum' };
const postAction = { id: 'action-post', inputHash: 'sha256:post' };

function world() {
	let next = 0;
	const { homes, state, store } = storeHomes();
	const deps: PlacesDependencies = {
		directory: memoryDirectory(),
		homes,
		newId: () => `00000000-0000-4000-8000-${String(++next).padStart(12, '0')}`,
		now: () => new Date('2026-12-12T10:00:00Z')
	};
	return { deps, state, home: () => store(placeId) };
}

async function forum(deps: PlacesDependencies) {
	return createPlace(deps, {
		organizationId: 'org-a',
		actor: 'agent:scout',
		slug: 'allotment-swap',
		title: 'Allotment Swap',
		placeId,
		action: forumAction
	});
}

async function opened(deps: PlacesDependencies) {
	const result = await openPlace(deps, scout, placeId);
	if (!result.ok) throw result.error;
	return result.value;
}

describe('a forum created for an action', () => {
	it('is created once when the acknowledgement is lost after the place committed', async () => {
		const { deps, state, home } = world();
		state.dropNext = true;

		const first = await forum(deps);
		const retried = await forum(deps);

		expect(first.ok && first.value.receipt?.actionId).toBe('action-forum');
		expect(retried).toEqual(first);
		expect(home().receipts(10)).toHaveLength(1);
		expect(await deps.directory.listForOrganisation('org-a')).toHaveLength(1);
	});
});

describe('a post made for an action', () => {
	it('is posted once when the acknowledgement is lost, and the retry gets the first post', async () => {
		const { deps, state, home } = world();
		await forum(deps);
		const place = await opened(deps);

		state.dropNext = true;
		const lost = await place.startThread({ body: 'Welcome!' }, postAction);
		const retried = await place.startThread({ body: 'Welcome!' }, postAction);

		expect(lost).toEqual({ ok: false, error: expect.any(PlaceUnavailableError) });
		expect(retried.ok && retried.value.receipt.actionId).toBe('action-post');
		expect(home().profile()).toMatchObject({ threadCount: 1, postCount: 1 });
		expect(
			home()
				.receipts(10)
				.filter((receipt) => receipt.verb === 'post')
		).toHaveLength(1);
	});

	it('answers the same input with the first result, and a changed one with conflict', async () => {
		const { deps } = world();
		await forum(deps);
		const place = await opened(deps);
		const started = await place.startThread({ title: 'Swaps', body: 'Open thread' });
		if (!started.ok) throw started.error;
		const threadId = started.value.thread.threadId;

		const first = await place.reply(threadId, { body: 'Welcome!' }, postAction);
		const again = await place.reply(threadId, { body: 'Welcome!' }, postAction);
		const changed = await place.reply(
			threadId,
			{ body: 'Welcome, all!' },
			{ id: postAction.id, inputHash: 'sha256:changed' }
		);

		expect(again).toEqual(first);
		expect(changed).toEqual({ ok: false, error: expect.any(ActionConflictError) });
	});

	it('makes a second post with identical text for a deliberate second action', async () => {
		const { deps, state, home } = world();
		await forum(deps);
		const place = await opened(deps);
		const started = await place.startThread({ title: 'Swaps', body: 'Open thread' });
		if (!started.ok) throw started.error;
		const threadId = started.value.thread.threadId;

		state.dropNext = true;
		await place.reply(threadId, { body: 'Welcome!' }, postAction);
		await place.reply(threadId, { body: 'Welcome!' }, postAction);
		await place.reply(threadId, { body: 'Welcome!' }, { id: 'action-second', inputHash: 'h' });

		const posts = home().thread(threadId, null, 10)?.posts.items ?? [];
		expect(posts.map((post) => post.body)).toEqual(['Open thread', 'Welcome!', 'Welcome!']);
	});
});
