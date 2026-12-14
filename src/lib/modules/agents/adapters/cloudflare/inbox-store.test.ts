import { beforeEach, describe, expect, it } from 'vitest';

import { chatLocale, inboxRules, parseInboxQuery, type ItemDraft } from '../../domain/item';
import type { InterpretBatch } from '../../ports/interpreter';
import { placeholderTurns } from '../placeholder/turns';
import { AgentStore } from './agent-store';
import { deliverOutbox } from './deliver-outbox';
import { memoryStorage } from './memory-storage.testing';

// The unified inbox inside one home: one item table for every channel, structural edges, entities,
// and FTS5 search, run on Node's SQLite like the rest of the store.

const t0 = new Date('2026-12-09T10:00:00Z');
const at = (minutes: number) => new Date(t0.getTime() + minutes * 60_000);

const birth = {
	agentId: 'agent-1',
	name: 'Scout',
	purpose: 'Find forums',
	owner: { organizationId: 'org-a', bornBy: 'user:alice', jurisdiction: null },
	actor: 'user:alice',
	bornAt: t0,
	ownerAddress: {
		id: 'addr-owner',
		localPart: 'scout.0000000000000000',
		givenTo: 'user:alice',
		label: 'Owner',
		policy: { accept: 'anyone' as const },
		until: null,
		actor: 'user:alice',
		at: t0
	}
};

let storage: ReturnType<typeof memoryStorage>;
let store: AgentStore;
let ids: number;

function newStore(db = memoryStorage()) {
	storage = db;
	ids = 0;
	store = new AgentStore(storage, () => `id-${String(++ids).padStart(4, '0')}`);
}

beforeEach(async () => {
	newStore();
	store.migrate();
	await store.birth(birth);
});

const query = (input: Parameters<typeof parseInboxQuery>[0] extends infer T ? Partial<T> : never) =>
	store.inbox(parseInboxQuery({ limit: 50, ...input }));

function email(overrides: Partial<ItemDraft> = {}): ItemDraft {
	return {
		channel: 'email',
		locale: 'email:root@example.com',
		author: 'person:owner@example.com',
		authorLabel: 'Sam Owner',
		trust: 'instruction',
		subject: 'Allotment forum',
		body: 'Please create a forum called Allotment Swap. Ask carol@example.org to help.',
		contentHash: 'sha256:aaa',
		externalId: 'm1@example.com',
		attachments: [
			{ key: 'agents/agent-1/files/abc', name: 'plan.pdf', type: 'application/pdf', size: 9 }
		],
		meta: { messageId: 'm1@example.com' },
		edges: [
			{ kind: 'sent-to', to: 'person:carol@example.org' },
			{ kind: 'mentions', to: 'person:carol@example.org' }
		],
		labels: { 'person:carol@example.org': 'Carol C' },
		...overrides
	};
}

async function arrived(draft: ItemDraft, minutes = 1) {
	const result = await store.arrive({ draft, at: at(minutes) });
	if (!result) throw new Error('expected an arrival');
	return result;
}

describe('an arrival', () => {
	it('stores the item once with a post receipt by its author, at depth 0', async () => {
		const { item, receipt, duplicate } = await arrived(email());

		expect(duplicate).toBe(false);
		expect(item).toMatchObject({
			channel: 'email',
			locale: 'email:root@example.com',
			author: 'person:owner@example.com',
			trust: 'instruction',
			subject: 'Allotment forum',
			externalId: 'm1@example.com',
			attachments: [{ key: 'agents/agent-1/files/abc', name: 'plan.pdf' }],
			meta: { messageId: 'm1@example.com' },
			receivedAt: at(1),
			status: null,
			receiptId: receipt.id
		});
		expect(receipt).toMatchObject({
			actor: 'person:owner@example.com',
			verb: 'post',
			target: `agent:agent-1/inbox/${item.id}`,
			contentHash: 'sha256:aaa',
			depth: 0
		});
		expect(store.trail(null, 1).items[0]).toEqual(receipt);
	});

	it('is the same item when redelivered: same sender id, nothing new written', async () => {
		const first = await arrived(email());
		const again = await arrived(email({ body: 'different bytes, same Message-ID' }), 2);

		expect(again).toEqual({ ...first, duplicate: true });
		expect(query({}).items).toHaveLength(1);
		expect(store.trail(null, 10).items.filter((receipt) => receipt.verb === 'post')).toHaveLength(
			1
		);
	});

	it('answers what a message already made before its body is read, and nothing for a new one', async () => {
		const draft = email();
		expect(await store.arrivedAs(draft.externalId!, draft.author)).toBeNull();
		const first = await arrived(draft);
		expect(await store.arrivedAs(draft.externalId!, draft.author)).toEqual({
			...first,
			duplicate: true
		});
		expect(await store.arrivedAs(draft.externalId!, 'person:someone-else@example.com')).toBeNull();
	});

	it('dedupes by content hash when the sender gives no id', async () => {
		await arrived(email({ externalId: null, contentHash: 'sha256:same' }));
		const again = await arrived(email({ externalId: null, contentHash: 'sha256:same' }), 2);
		expect(again.duplicate).toBe(true);
		expect(again.item.externalId).toBe('sha256:same');
	});

	it('writes entities for its author, locale, and the people it names, with labels and counts', async () => {
		await arrived(email());
		await arrived(email({ externalId: 'm2@example.com', edges: [] }), 5);

		const view = store.item(query({}).items[1].id);
		expect(view?.entities).toEqual(
			expect.arrayContaining([
				{
					key: 'person:owner@example.com',
					label: 'Sam Owner',
					firstSeen: at(1),
					lastSeen: at(5),
					items: 2
				},
				{
					key: 'email:root@example.com',
					label: null,
					firstSeen: at(1),
					lastSeen: at(5),
					items: 2
				},
				{
					key: 'person:carol@example.org',
					label: 'Carol C',
					firstSeen: at(1),
					lastSeen: at(1),
					items: 1
				}
			])
		);
	});

	it('never takes chat: chat arrives through post, which starts a turn', async () => {
		await expect(arrived(email({ channel: 'chat' }))).rejects.toThrow(/post/);
	});

	it('is refused by a home that was never born', async () => {
		const empty = new AgentStore(memoryStorage());
		empty.migrate();
		expect(await empty.arrive({ draft: email(), at: t0 })).toBeNull();
	});
});

describe('the inbox', () => {
	beforeEach(async () => {
		await arrived(email(), 1);
		await arrived(
			{
				...email(),
				channel: 'webhook',
				locale: 'hook:zapier',
				author: 'hook:zapier',
				authorLabel: null,
				subject: 'Welcome',
				body: 'Post a welcome message in place:allotment-swap',
				contentHash: 'sha256:bbb',
				externalId: 'evt_1',
				attachments: [],
				meta: { type: 'instruction' },
				edges: [{ kind: 'mentions', to: 'place:allotment-swap' }]
			},
			2
		);
		await store.post({
			draft: { body: 'How is the allotment forum going?', clientId: 'c-1' },
			author: 'user:alice',
			trust: 'instruction',
			at: at(3)
		});
	});

	it('lists every channel newest first, with a preview and no full body', () => {
		const page = query({});
		expect(page.items.map((entry) => [entry.channel, entry.author])).toEqual([
			['chat', 'user:alice'],
			['webhook', 'hook:zapier'],
			['email', 'person:owner@example.com']
		]);
		expect(page.items[2].preview).toMatch(/^Please create a forum/);
		expect(page.items[2]).not.toHaveProperty('body');
		expect(page.items[0]).toMatchObject({ locale: chatLocale, status: 'delivered', snippet: null });
	});

	it('filters by channel, author, and locale', () => {
		expect(query({ channel: 'webhook' }).items.map((entry) => entry.author)).toEqual([
			'hook:zapier'
		]);
		expect(query({ author: 'person:OWNER@example.com' }).items).toHaveLength(1);
		expect(query({ locale: chatLocale }).items.map((entry) => entry.channel)).toEqual(['chat']);
	});

	it('searches subject and body, stemmed and prefixed, with the hits marked', () => {
		const page = query({ q: 'allotments forum' });
		expect(page.items.map((entry) => entry.channel)).toEqual(['chat', 'email']);
		expect(page.items[1].snippet?.filter((part) => part.hit).map((part) => part.text)).toEqual(
			expect.arrayContaining(['Allotment', 'forum'])
		);
		expect(query({ q: 'welc' }).items.map((entry) => entry.channel)).toEqual(['webhook']);
		expect(query({ q: 'allotment', channel: 'email' }).items).toHaveLength(1);
		expect(query({ q: 'nothing-like-this' }).items).toEqual([]);
	});

	it('pages with no gaps or repeats, with and without a search', () => {
		for (const q of [undefined, 'allotment']) {
			const seen: string[] = [];
			let before: string | null = null;
			do {
				const page = store.inbox(parseInboxQuery({ q, before, limit: 1 }));
				seen.push(...page.items.map((entry) => entry.id));
				before = page.next;
			} while (before);
			expect(seen).toEqual(query({ q }).items.map((entry) => entry.id));
		}
	});

	it('treats a tampered cursor as the newest page', () => {
		expect(query({ before: 'garbage' }).items).toHaveLength(3);
	});

	it('reads chat by the chat locale, and searches within a sender or a channel by exact terms', () => {
		expect(query({ channel: 'chat' }).items.map((entry) => entry.author)).toEqual(['user:alice']);
		expect(query({ q: 'allotment', author: 'person:owner@example.com' }).items).toHaveLength(1);
		expect(query({ q: 'welcome', author: 'hook:zapier' }).items).toHaveLength(1);
		expect(query({ q: 'welc', author: 'hook:zapier' }).items).toEqual([]);
		expect(query({ q: 'welc', channel: 'webhook' }).items).toEqual([]);
		expect(query({ q: 'welc' }).items).toHaveLength(1); // unfiltered, the last term is a prefix
	});
});

describe('an inbox filter that finds little (scan-budget.md, fixes 5 and 6)', () => {
	const many = inboxRules.pageReadMax + 200;
	beforeEach(async () => {
		await arrived(
			email({
				channel: 'voice',
				locale: 'voice:call-1',
				author: 'person:caller@example.com',
				subject: null,
				body: 'A voicemail about the quince tree',
				contentHash: 'sha256:voice',
				externalId: 'call-1',
				attachments: [],
				edges: []
			}),
			1
		);
		for (let i = 0; i < many; i++) {
			await arrived(
				email({
					author: `person:grower${i % 2}@example.com`,
					authorLabel: null,
					body: `Allotment news ${i}`,
					contentHash: `sha256:news-${i}`,
					externalId: `news-${i}@example.com`,
					attachments: [],
					edges: []
				}),
				2
			);
		}
	});

	/** Every page of a query, following the cursor to the end. */
	const pages = (input: Parameters<typeof query>[0]) => {
		const out: string[][] = [];
		let before: string | null = null;
		do {
			const page = store.inbox(parseInboxQuery({ limit: 20, ...input, before }));
			out.push(page.items.map((entry) => entry.id));
			before = page.next;
		} while (before && out.length < 10);
		return out;
	};

	it('pages a rare channel a window at a time, with a cursor past the windows that hold none', () => {
		const found = pages({ channel: 'voice' });
		expect(found[0]).toEqual([]);
		expect(found.flat()).toHaveLength(1);
		expect(found.at(-1)).toHaveLength(1);
	});

	it('pages a rare word in one sender the same way, and a search within a rare channel', () => {
		expect(pages({ q: 'quince', author: 'person:caller@example.com' }).flat()).toHaveLength(1);
		const sender = pages({ q: 'quince', author: 'person:grower0@example.com' });
		expect(sender.flat()).toEqual([]);
		expect(sender).toHaveLength(1); // the sender has fewer than a window of items: one page
		const voice = pages({ q: 'quince', channel: 'voice' });
		expect(voice[0]).toEqual([]);
		expect(voice.flat()).toHaveLength(1);
	});

	it('fills a page from the window when the filter matches often', () => {
		expect(pages({ channel: 'email' })[0]).toHaveLength(20);
		expect(pages({ q: 'allotment', author: 'person:grower1@example.com' })[0]).toHaveLength(20);
	});
});

describe('an item and the graph around it', () => {
	it('answers who, the thread, and what replied to it', async () => {
		const first = await arrived(email(), 1);
		const reply = await arrived(
			email({
				externalId: 'm2@example.com',
				author: 'person:carol@example.org',
				authorLabel: 'Carol C',
				trust: 'content',
				body: 'Happy to help.',
				contentHash: 'sha256:ccc',
				edges: [{ kind: 'reply-to', to: 'email:m1@example.com' }]
			}),
			2
		);
		await arrived(
			email({ locale: 'email:other', externalId: 'm9@x', contentHash: 'sha256:ddd' }),
			3
		);

		const view = store.item(first.item.id);
		expect(view?.item.body).toMatch(/Allotment Swap/);
		expect(view?.receipt?.id).toBe(first.receipt.id);
		expect(view?.edges).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					from: `item:${first.item.id}`,
					kind: 'from',
					to: 'person:owner@example.com'
				}),
				expect.objectContaining({ kind: 'in-locale', to: 'email:root@example.com' }),
				expect.objectContaining({ kind: 'sent-to', to: 'person:carol@example.org' }),
				expect.objectContaining({
					from: `item:${reply.item.id}`,
					kind: 'reply-to',
					to: 'email:m1@example.com'
				})
			])
		);
		expect(view?.thread.map((entry) => entry.id)).toEqual([reply.item.id, first.item.id]);
		expect(view?.replies.map((entry) => entry.id)).toEqual([reply.item.id]);

		// Replies never become entities; the person who replied does.
		const replyView = store.item(reply.item.id);
		expect(replyView?.entities.map((entity) => entity.key)).not.toContain('email:m1@example.com');
	});

	it('answers what a chat message caused: the reply, and the receipts caused by its receipt', async () => {
		const sent = await store.post({
			draft: { body: 'hello', clientId: 'c-1' },
			author: 'user:alice',
			trust: 'instruction',
			at: at(1)
		});
		if (!sent || sent === 'conflict') throw new Error('expected a stored message');
		await deliverOutbox(store, {
			directory: { project: async () => {} },
			turns: placeholderTurns,
			now: () => at(2)
		});

		const view = store.item(sent.message.id);
		expect(view?.item).toMatchObject({ trust: 'instruction', status: 'answered' });
		expect(view?.caused.items.map((entry) => [entry.author, entry.trust])).toEqual([
			['agent:agent-1', 'self']
		]);
		expect(view?.caused.receipts.map((receipt) => [receipt.actor, receipt.depth])).toEqual([
			['agent:agent-1', 1]
		]);
		const reply = view?.caused.items[0];
		expect(store.item(reply?.id ?? '')?.causedBy?.id).toBe(sent.message.id);
		expect(store.item(reply?.id ?? '')?.edges).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ kind: 'caused-by', to: `item:${sent.message.id}` })
			])
		);
	});

	it('is null for an id the home does not hold', () => {
		expect(store.item('nope')).toBeNull();
	});

	it('reads as one graph through the graph_edge view', async () => {
		const { item } = await arrived(email());
		const rows = storage.db
			.prepare(`SELECT kind, to_key FROM graph_edge WHERE item_id = ? ORDER BY kind, to_key`)
			.all(item.id);
		expect(rows.map((row) => `${row.kind} ${row.to_key}`)).toEqual([
			'from person:owner@example.com',
			'in-locale email:root@example.com',
			'mentions person:carol@example.org',
			'sent-to person:carol@example.org'
		]);
	});
});

describe('the interpret seam', () => {
	it('costs an arrival nothing and hands each item on once, oldest first', async () => {
		await arrived(email(), 1);
		await arrived(email({ externalId: 'm2', contentHash: 'sha256:2' }), 2);
		expect(store.pending()).toEqual([]); // no outbox row per arrival

		const batches: InterpretBatch[] = [];
		const interpreter = {
			interpret: async (batch: InterpretBatch) => {
				batches.push(batch);
			}
		};
		const targets = {
			directory: { project: async () => {} },
			turns: placeholderTurns,
			interpreter,
			handOnDelayMs: 0,
			now: () => at(5)
		};
		await deliverOutbox(store, targets);
		await deliverOutbox(store, targets);

		expect(batches).toHaveLength(1);
		expect(batches[0]).toMatchObject({ agentId: 'agent-1', agent: 'agent:agent-1' });
		expect(batches[0].items.map((item) => item.externalId)).toEqual(['m1@example.com', 'm2']);
		expect(store.uninterpreted()).toEqual([]);
	});

	it('offers a batch again when the interpreter refuses it', async () => {
		await arrived(email(), 1);
		await expect(
			deliverOutbox(store, {
				directory: { project: async () => {} },
				turns: placeholderTurns,
				interpreter: {
					interpret: async () => {
						throw new Error('queue unavailable');
					}
				},
				handOnDelayMs: 0,
				now: () => at(5)
			})
		).rejects.toThrow('queue unavailable');
		expect(store.uninterpreted()).toHaveLength(1);
	});
});

describe('moving a stage 2 home into the inbox', () => {
	it('keeps every message, its id, order, and cursor, and makes it searchable', async () => {
		newStore();
		store.migrate(3);
		const db = storage.db;
		// A home as stage 2 left it: born with a handle, which migration 5 drops (ADR 0007).
		db.exec(`
			INSERT INTO profile (agent_id, handle, name, purpose, version, discoverable, born_at, updated_at)
			VALUES ('agent-1', 'scout', 'Scout', 'Find forums', 1, 1, 0, 0);
		`);
		const digest = await crypto.subtle.digest(
			'SHA-256',
			new TextEncoder().encode('Find me an allotment forum')
		);
		const hash = `sha256:${Buffer.from(digest).toString('hex')}`;
		db.exec(`
			INSERT INTO receipt VALUES ('r1', 'user:alice', 'post', 'agent:agent-1/message/m1', 1, 'ok', '${hash}', 1000, NULL, 'r1', 0, 'platform', NULL);
			INSERT INTO receipt VALUES ('r2', 'agent:agent-1', 'post', 'agent:agent-1/message/m2', 1, 'ok', 'sha256:2', 2000, 'r1', 'r1', 1, 'platform', NULL);
			INSERT INTO message VALUES ('m1', 2, 'user:alice', 'c-1', 'Find me an allotment forum', '${hash}', 1000, NULL, 'answered', NULL, 'r1');
			INSERT INTO message VALUES ('m2', 3, 'agent:agent-1', NULL, 'received', 'sha256:2', 2000, 'm1', 'delivered', NULL, 'r2');
		`);
		// The cursors a client already holds: base64url of `m<seq>`, as stage 2 handed them out.
		// Since stage 8 a cursor also names its agent; the old ones are still read.
		const held = (seq: number) => btoa(`m${seq}`).replace(/=+$/, '');
		const cursor = (seq: number) => btoa(`m${seq}.agent-1`).replace(/=+$/, '');

		store.migrate();

		const after = store.messages(null, 10);
		expect(after.items.map((m) => [m.id, m.status, m.cursor, m.clientId])).toEqual([
			['m1', 'answered', cursor(2), 'c-1'],
			['m2', 'delivered', cursor(3), null]
		]);
		for (const from of [after.items[0].cursor, held(2)]) {
			const next = store.messages(from, 10);
			expect(next !== 'invalid_cursor' && next.items.map((m) => m.id)).toEqual(['m2']);
		}
		expect(query({ q: 'allotment' }).items.map((entry) => [entry.id, entry.trust])).toEqual([
			['m1', 'instruction']
		]);
		// Stage 6 (home migration 7): the agent's own words are `self`.
		expect(store.item('m2')?.item).toMatchObject({ trust: 'self', causeId: 'm1' });
		expect(store.item('m1')?.entities.map((entity) => [entity.key, entity.items])).toEqual(
			expect.arrayContaining([
				['user:alice', 1],
				[chatLocale, 2]
			])
		);
		// A retry of a message sent before the move is still recognised.
		const retry = await store.post({
			draft: { body: 'Find me an allotment forum', clientId: 'c-1' },
			author: 'user:alice',
			at: at(9)
		});
		expect(retry !== 'conflict' && retry?.message.id).toBe('m1');
		expect(db.prepare(`SELECT name FROM sqlite_master WHERE name = 'message'`).all()).toEqual([]);
	});
});

describe('entities on first sight (stage 9)', () => {
	const sender = 'person:bob@example.com';
	const fromBob = (n: number, label: string | null) =>
		email({
			author: sender,
			authorLabel: label,
			externalId: `b${n}@example.com`,
			contentHash: `sha256:b${n}`,
			edges: []
		});
	/** Rows the entity statements of the next arrival wrote. */
	const entityRows = async (draft: ItemDraft, minutes: number) => {
		const from = storage.statements.length;
		await arrived(draft, minutes);
		return storage.statements
			.slice(from)
			.filter((s) => /INSERT INTO entity/.test(s.query))
			.reduce((sum, s) => sum + s.rowsWritten, 0);
	};
	const entity = (key: string) =>
		store.item(query({}).items[0].id)?.entities.find((e) => e.key === key);

	it('writes a new sender once, with first seen the arrival time', async () => {
		expect(await entityRows(fromBob(1, 'Bob'), 1)).toBe(2); // the sender and the thread
		expect(entity(sender)).toEqual({
			key: sender,
			label: 'Bob',
			firstSeen: at(1),
			lastSeen: at(1),
			items: 1
		});
	});

	it('writes nothing for a sender seen again with the same name, and still counts it', async () => {
		await arrived(fromBob(1, 'Bob'), 1);
		expect(await entityRows(fromBob(2, 'Bob'), 5)).toBe(0);
		expect(await entityRows(fromBob(3, null), 6)).toBe(0);
		expect(entity(sender)).toMatchObject({
			label: 'Bob',
			firstSeen: at(1),
			lastSeen: at(6),
			items: 3
		});
	});

	it('writes a label the sender did not have once, and nothing after', async () => {
		await arrived(fromBob(1, null), 1);
		expect(await entityRows(fromBob(2, 'Bob'), 2)).toBe(1);
		expect(await entityRows(fromBob(3, 'Bob'), 3)).toBe(0);
		expect(entity(sender)?.label).toBe('Bob');
	});

	it('shows the newest label when a name changes', async () => {
		await arrived(fromBob(1, 'Bob'), 1);
		expect(await entityRows(fromBob(2, 'Robert'), 2)).toBe(1);
		expect(entity(sender)?.label).toBe('Robert');
	});

	it('counts to one past the cap, which reads as more than it, with last seen the newest', async () => {
		const cap = inboxRules.entityItemsCounted;
		for (let n = 1; n <= cap + 5; n++) await arrived(fromBob(n, 'Bob'), n);
		expect(entity(sender)).toMatchObject({ lastSeen: at(cap + 5), items: cap + 1 });
	});

	it('counts an item once however many roles name the key, and never counts a reply-to', async () => {
		await arrived(email(), 1); // carol is sent-to and mentioned: one item
		await arrived(
			email({
				author: 'person:carol@example.org',
				authorLabel: null,
				externalId: 'm3@example.com',
				contentHash: 'sha256:m3',
				edges: [
					{ kind: 'sent-to', to: 'person:carol@example.org' },
					{ kind: 'reply-to', to: 'email:m1@example.com' }
				]
			}),
			4
		);
		expect(entity('person:carol@example.org')).toMatchObject({
			label: 'Carol C',
			firstSeen: at(1),
			lastSeen: at(4),
			items: 2
		});
	});
});
