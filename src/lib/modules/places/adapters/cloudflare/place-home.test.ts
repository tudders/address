import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';

import type { ActorKey } from '../../domain/place';
import { PlaceStore, type PlaceStorage } from './place-store';

// The PlaceHome Durable Object is a thin RPC shell over PlaceStore. These tests run the store's real
// SQL against Node's SQLite, standing in for Durable Object storage's `sql.exec` and
// `transactionSync` — same engine, foreign keys on, as in the Workers runtime.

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

const alice: ActorKey = 'user:alice';
const bot: ActorKey = 'agent:scout';
const t0 = new Date('2026-12-01T10:00:00Z');
const at = (minutes: number) => new Date(t0.getTime() + minutes * 60_000);

const opening = {
	placeId: 'place-1',
	slug: 'garden',
	title: 'Garden',
	description: 'Talk about plants.',
	visibility: 'public' as const,
	actor: alice,
	at: t0
};

let store: PlaceStore;

beforeEach(async () => {
	store = new PlaceStore(memoryStorage());
	store.migrate();
	store.migrate(); // idempotent, as on every Durable Object construction
	await store.open(opening);
});

function start(threadId: string, minutes: number) {
	return store.startThread({
		threadId,
		postId: `${threadId}-p0`,
		title: `Thread ${threadId}`,
		body: `Opening ${threadId}`,
		author: alice,
		at: at(minutes)
	});
}

describe('PlaceStore.open', () => {
	it('writes the profile and one create receipt for the place address', async () => {
		const profile = store.profile();
		expect(profile).toMatchObject({
			placeId: 'place-1',
			address: 'place:garden',
			type: 'genesis.collection',
			version: 1,
			createdBy: alice,
			threadCount: 0,
			postCount: 0,
			lastPostAt: null
		});
		const receipts = store.receipts(10);
		expect(receipts).toHaveLength(1);
		expect(receipts[0]).toMatchObject({
			verb: 'create',
			target: 'place:garden',
			depth: 0,
			causeId: null,
			witness: 'platform'
		});
		expect(receipts[0].rootCauseId).toBe(receipts[0].id);
		expect(receipts[0].contentHash).toMatch(/^sha256:[0-9a-f]{64}$/);
	});

	it('is idempotent for the same place id and refuses another', async () => {
		const first = store.receipts(1)[0];
		const again = await store.open(opening);
		expect(again.id).toBe(first.id);
		expect(store.receipts(10)).toHaveLength(1);
		await expect(store.open({ ...opening, placeId: 'place-2' })).rejects.toThrow(/another place/);
	});
});

describe('PlaceStore.startThread', () => {
	it('writes the thread, its opening post, and a create→post receipt chain atomically', async () => {
		const { thread, post, receipts } = await start('t1', 5);

		expect(thread).toMatchObject({ threadId: 't1', postCount: 1, openingPostId: 't1-p0' });
		expect(post).toMatchObject({ postId: 't1-p0', threadId: 't1', seq: 1, replyTo: null });
		expect(post.contentHash).toMatch(/^sha256:[0-9a-f]{64}$/);

		const [created, posted] = receipts;
		expect(created).toMatchObject({
			verb: 'create',
			target: 'place:garden/thread/t1',
			depth: 0,
			causeId: null
		});
		expect(posted).toMatchObject({
			verb: 'post',
			target: 'place:garden/post/t1-p0',
			causeId: created.id,
			rootCauseId: created.id,
			depth: 1,
			contentHash: post.contentHash
		});

		// Newest first, in write order.
		const log = store.receipts(10);
		expect(log.map((r) => r.verb)).toEqual(['post', 'create', 'create']);
		expect(log.slice(0, 2).map((r) => r.id)).toEqual([posted.id, created.id]);
		expect(store.thread('t1', null, 10)?.posts.items).toEqual([post]);
		expect(store.profile()).toMatchObject({ threadCount: 1, postCount: 1, lastPostAt: at(5) });
	});

	it('writes nothing when any part fails', async () => {
		await start('t1', 1);
		await expect(start('t1', 2)).rejects.toThrow();
		expect(store.receipts(10)).toHaveLength(3);
		expect(store.profile()).toMatchObject({ threadCount: 1, postCount: 1 });
	});

	it('refuses a home that was never opened', async () => {
		const empty = new PlaceStore(memoryStorage());
		empty.migrate();
		await expect(
			empty.startThread({
				threadId: 't',
				postId: 'p',
				title: 'x',
				body: 'y',
				author: alice,
				at: t0
			})
		).rejects.toThrow(/not been opened/);
	});
});

describe('PlaceStore.reply', () => {
	it('appends in place-wide order and keeps counters in step', async () => {
		await start('t1', 1);
		await start('t2', 2);
		const r1 = await store.reply({
			postId: 'r1',
			threadId: 't1',
			replyTo: 't1-p0',
			body: 'Agreed.',
			author: bot,
			at: at(3)
		});
		const r2 = await store.reply({
			postId: 'r2',
			threadId: 't1',
			replyTo: null,
			body: 'Also.',
			author: alice,
			at: at(4)
		});
		if (!r1.ok || !r2.ok) throw new Error('expected replies to land');

		expect([r1.post.seq, r2.post.seq]).toEqual([3, 4]);
		expect(r1.post.replyTo).toBe('t1-p0');
		expect(r1.receipt).toMatchObject({
			verb: 'post',
			target: 'place:garden/post/r1',
			depth: 0,
			actor: bot
		});

		const t1 = store.thread('t1', null, 10);
		expect(t1?.posts.items.map((p) => p.postId)).toEqual(['t1-p0', 'r1', 'r2']);
		expect(t1?.thread).toMatchObject({ postCount: 3, lastPostAt: at(4) });
		expect(store.profile()).toMatchObject({ threadCount: 2, postCount: 4, lastPostAt: at(4) });
		// The reply bumped t1 above t2.
		expect(store.threads(null, 10).items.map((t) => t.threadId)).toEqual(['t1', 't2']);
	});

	it('answers no_thread for a missing thread and no_parent for a post in another thread', async () => {
		await start('t1', 1);
		await start('t2', 2);
		const base = { postId: 'x', body: 'Hi', author: alice, at: at(3) };

		expect(await store.reply({ ...base, threadId: 'nope', replyTo: null })).toEqual({
			ok: false,
			reason: 'no_thread'
		});
		expect(await store.reply({ ...base, threadId: 't1', replyTo: 't2-p0' })).toEqual({
			ok: false,
			reason: 'no_parent'
		});
		expect(await store.reply({ ...base, threadId: 't1', replyTo: 'ghost' })).toEqual({
			ok: false,
			reason: 'no_parent'
		});
		expect(store.profile()).toMatchObject({ postCount: 2 });
		expect(store.receipts(100)).toHaveLength(5);
	});
});

describe('keyset pagination', () => {
	it('pages threads most recently active first without gaps or repeats', async () => {
		// Two threads share a timestamp so the id tiebreak is exercised across a page boundary.
		for (const [id, minutes] of [
			['a', 1],
			['b', 2],
			['c', 3],
			['d', 3],
			['e', 5]
		] as const) {
			await start(id, minutes);
		}

		const seen: string[] = [];
		let cursor: string | null = null;
		let pages = 0;
		do {
			const page = store.threads(cursor, 2);
			seen.push(...page.items.map((t) => t.threadId));
			cursor = page.next;
			pages += 1;
		} while (cursor);

		expect(seen).toEqual(['e', 'd', 'c', 'b', 'a']);
		expect(pages).toBe(3);
	});

	it('pages a thread’s posts in order of receipt', async () => {
		await start('t1', 0);
		for (let i = 1; i <= 4; i += 1) {
			await store.reply({
				postId: `r${i}`,
				threadId: 't1',
				replyTo: null,
				body: `Reply ${i}`,
				author: alice,
				at: at(i)
			});
		}

		const first = store.thread('t1', null, 2);
		expect(first?.posts.items.map((p) => p.postId)).toEqual(['t1-p0', 'r1']);
		const second = store.thread('t1', first!.posts.next, 2);
		expect(second?.posts.items.map((p) => p.postId)).toEqual(['r2', 'r3']);
		const third = store.thread('t1', second!.posts.next, 2);
		expect(third?.posts.items.map((p) => p.postId)).toEqual(['r4']);
		expect(third?.posts.next).toBeNull();
	});

	it('treats a malformed cursor as the first page and a missing thread as null', async () => {
		await start('t1', 1);
		expect(store.threads('not-a-cursor!!', 10).items).toHaveLength(1);
		expect(store.threads('eyJ4IjoxfQ', 10).items).toHaveLength(1);
		expect(store.thread('t1', '%%%', 10)?.posts.items).toHaveLength(1);
		expect(store.thread('missing', null, 10)).toBeNull();
	});
});

describe('a place nobody opened', () => {
	it('is not born until it is opened, and asking writes nothing', () => {
		const storage = memoryStorage();
		const fresh = new PlaceStore(storage);
		expect(fresh.isBorn()).toBe(false);
		expect(storage.sql.exec(`SELECT name FROM sqlite_master`).toArray()).toEqual([]);

		fresh.migrate();
		expect(fresh.isBorn()).toBe(true);
	});
});
