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

const placeId = '0b6c8a52-3f1e-4c47-9a1d-5e2f7b9c1d00';
const opening = {
	placeId,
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

async function start(threadId: string, minutes: number) {
	const started = await store.startThread({
		threadId,
		postId: `${threadId}-p0`,
		title: `Thread ${threadId}`,
		body: `Opening ${threadId}`,
		author: alice,
		at: at(minutes)
	});
	if (!started.ok) throw new Error('expected the thread to start');
	return started;
}

describe('PlaceStore.open', () => {
	it('writes the profile and one create receipt for the place address', async () => {
		const profile = store.profile();
		expect(profile).toMatchObject({
			placeId,
			slug: 'garden',
			address: `place:${placeId}`,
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
			target: `place:${placeId}`,
			depth: 0,
			causeId: null,
			witness: 'platform',
			actionId: null
		});
		expect(receipts[0].rootCauseId).toBe(receipts[0].id);
		expect(receipts[0].contentHash).toMatch(/^sha256:[0-9a-f]{64}$/);
	});

	it('is idempotent for the same place id and refuses another', async () => {
		const first = store.receipts(1)[0];
		const again = await store.open(opening);
		expect(again).toEqual({ ok: true, receipt: first });
		expect(store.receipts(10)).toHaveLength(1);
		await expect(store.open({ ...opening, placeId: 'place-2' })).rejects.toThrow(/another place/);
	});

	it('keeps a place with no label', async () => {
		const unlabelled = new PlaceStore(memoryStorage());
		unlabelled.migrate();
		expect(await unlabelled.open({ ...opening, slug: null })).toMatchObject({ ok: true });
		expect(unlabelled.profile()).toMatchObject({ slug: null, address: `place:${placeId}` });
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
			target: `place:${placeId}/thread/t1`,
			depth: 0,
			causeId: null
		});
		expect(posted).toMatchObject({
			verb: 'post',
			target: `place:${placeId}/post/t1-p0`,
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
			target: `place:${placeId}/post/r1`,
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

		// Recall R2: an agent reading again starts after the last post it read, by its sequence.
		const [, read] = first!.posts.items;
		const again = store.thread('t1', null, 2, read.seq);
		expect(again?.posts.items.map((p) => p.postId)).toEqual(['r2', 'r3']);
		expect(store.thread('t1', again!.posts.next, 2, read.seq)?.posts.items).toHaveLength(1);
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

// The retry rule (agents stage 6): the place commits an action id with its result. The same actor
// with the same id and hash gets the first result; another hash is `conflict` and writes nothing;
// a new id is a new action.
describe('actions', () => {
	const action = { id: 'action-a', inputHash: 'sha256:first' };
	const changed = { id: 'action-a', inputHash: 'sha256:changed' };

	function reply(postId: string, withAction = action, author: ActorKey = bot) {
		return store.reply({
			postId,
			threadId: 't1',
			replyTo: null,
			body: 'Welcome!',
			author,
			at: at(10),
			action: withAction
		});
	}

	function startWith(threadId: string, withAction = action) {
		return store.startThread({
			threadId,
			postId: `${threadId}-p0`,
			title: 'Welcome',
			body: 'Welcome!',
			author: bot,
			at: at(10),
			action: withAction
		});
	}

	it('commits the action id on the receipt it writes', async () => {
		await start('t1', 1);
		const first = await reply('r1');

		expect(first.ok && first.receipt.actionId).toBe('action-a');
		expect(store.receipts(1)[0]).toMatchObject({
			actionId: 'action-a',
			target: `place:${placeId}/post/r1`
		});
	});

	it('answers a reply retried after a lost acknowledgement with the first post, and writes once', async () => {
		await start('t1', 1);
		const first = await reply('r1');
		// The acknowledgement was lost; the caller retries with fresh ids and the same action.
		const retried = await reply('r1-again');

		expect(retried).toEqual(first);
		expect(store.thread('t1', null, 10)?.posts.items.map((p) => p.postId)).toEqual(['t1-p0', 'r1']);
		expect(store.receipts(100).filter((r) => r.verb === 'post')).toHaveLength(2);
		expect(store.profile()).toMatchObject({ postCount: 2 });
	});

	it('refuses the same id with another input as a conflict, writing nothing', async () => {
		await start('t1', 1);
		await reply('r1');
		const before = store.receipts(100);

		expect(await reply('r2', changed)).toEqual({ ok: false, reason: 'conflict' });
		expect(store.receipts(100)).toEqual(before);
		expect(store.profile()).toMatchObject({ postCount: 2 });
	});

	it('makes a second post for a new action id, even with identical text', async () => {
		await start('t1', 1);
		await reply('r1');
		const second = await reply('r2', { id: 'action-b', inputHash: 'sha256:first' });

		expect(second.ok && second.post.body).toBe('Welcome!');
		expect(store.thread('t1', null, 10)?.posts.items.map((p) => p.body)).toEqual([
			'Opening t1',
			'Welcome!',
			'Welcome!'
		]);
	});

	it('keys an action by actor: another actor with the same id is its own action', async () => {
		await start('t1', 1);
		await reply('r1');
		const other = await reply('r2', action, alice);

		expect(other.ok && other.post.postId).toBe('r2');
	});

	it('answers a retried thread start with the thread and post it first made', async () => {
		const first = await startWith('t1');
		const retried = await startWith('t1-again');

		if (!first.ok || !retried.ok) throw new Error('expected the thread to start');
		expect(retried.thread.threadId).toBe('t1');
		expect(retried.post).toEqual(first.post);
		expect(retried.receipts.map((r) => r.id)).toEqual(first.receipts.map((r) => r.id));
		// The action rides on the post; the thread's `create` is caused by nothing and carries none.
		expect(first.receipts.map((r) => r.actionId)).toEqual([null, 'action-a']);
		expect(store.profile()).toMatchObject({ threadCount: 1, postCount: 1 });
		expect(await startWith('t2', changed)).toEqual({ ok: false, reason: 'conflict' });
		expect(store.profile()).toMatchObject({ threadCount: 1 });
	});

	it('answers a retried open with the first create receipt, and a changed one with conflict', async () => {
		const storage = memoryStorage();
		const fresh = new PlaceStore(storage);
		fresh.migrate();
		const forum = { ...opening, actor: bot, slug: 'allotment-swap', action };

		const first = await fresh.open(forum);
		const retried = await fresh.open({ ...forum, at: at(5) });

		expect(first.ok && first.receipt).toMatchObject({ verb: 'create', actionId: 'action-a' });
		expect(retried).toEqual(first);
		expect(await fresh.open({ ...forum, title: 'Other', action: changed })).toEqual({
			ok: false,
			reason: 'conflict'
		});
		expect(fresh.receipts(10)).toHaveLength(1);
	});
});

describe('schema versions', () => {
	// A place as stage 5 left it: the version 1 tables, no meta table, and receipts that target the
	// slug. Written as the old code wrote it.
	function stageFivePlace(): PlaceStorage {
		const storage = memoryStorage();
		new PlaceStore(storage).migrate(1);
		storage.sql.exec('DROP TABLE meta');
		storage.sql.exec(
			`INSERT INTO place (place_id, slug, title, description, type, visibility, version,
			 created_by, created_at) VALUES (?, 'garden', 'Garden', '', 'genesis.collection',
			 'public', 1, ?, ?)`,
			placeId,
			alice,
			t0.getTime()
		);
		storage.sql.exec(
			`INSERT INTO receipt (id, actor, verb, target, target_version, result, content_hash,
			 occurred_at, cause_id, root_cause_id, depth, witness, signature)
			 VALUES ('old-create', ?, 'create', 'place:garden', 1, 'ok', 'sha256:x', ?, NULL,
			 'old-create', 0, 'platform', NULL)`,
			alice,
			t0.getTime()
		);
		return storage;
	}

	it('brings a place born before versioning up to date when it wakes', async () => {
		const storage = stageFivePlace();
		const old = new PlaceStore(storage);
		expect(old.isBorn()).toBe(true);

		old.migrate();
		old.migrate(); // once current, waking again changes nothing

		expect(old.profile()).toMatchObject({ slug: 'garden', address: `place:${placeId}` });
		// Receipts already written keep their slug targets.
		expect(old.receipts(10)).toEqual([
			expect.objectContaining({ id: 'old-create', target: 'place:garden', actionId: null })
		]);
		// A retried open finds the first create receipt by order, not by target.
		expect(await old.open({ ...opening, at: at(1) })).toMatchObject({
			ok: true,
			receipt: { id: 'old-create' }
		});
		// New receipts target the id.
		const started = await old.startThread({
			threadId: 't1',
			postId: 'p1',
			title: 'Hi',
			body: 'Hello',
			author: alice,
			at: at(2)
		});
		expect(started.ok && started.receipts.map((r) => r.target)).toEqual([
			`place:${placeId}/thread/t1`,
			`place:${placeId}/post/p1`
		]);
	});

	it('makes the label optional and adds the retry index, keeping every column', () => {
		const storage = stageFivePlace();
		new PlaceStore(storage).migrate();
		const columns = storage.sql
			.exec<{ name: string; notnull: number }>(`PRAGMA table_info(place)`)
			.toArray();
		expect(columns.find((c) => c.name === 'slug')).toMatchObject({ notnull: 0 });
		expect(columns.map((c) => c.name)).toContain('last_post_at');
		const indexes = storage.sql
			.exec<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'index'`)
			.toArray()
			.map((row) => row.name);
		expect(indexes).toContain('receipt_action_idx');
	});
});
