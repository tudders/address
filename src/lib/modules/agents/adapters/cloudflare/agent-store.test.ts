import { beforeEach, describe, expect, it } from 'vitest';

import { decodeCursor } from '$lib/shared/keyset-cursor';
import type { Turns } from '../../ports/turns';
import { placeholderReply, placeholderTurns } from '../placeholder/turns';
import { AgentStore, schemaVersion } from './agent-store';
import { deliverOutbox } from './deliver-outbox';
import { memoryStorage } from './memory-storage.testing';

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

beforeEach(async () => {
	ids = 0;
	storage = memoryStorage();
	store = new AgentStore(storage, () => `id-${String(++ids).padStart(4, '0')}`);
	store.migrate();
	store.migrate(); // idempotent, as on every Durable Object construction
	await store.birth(birth);
});

describe('the home owns itself (stage 4)', () => {
	const tables = (db: ReturnType<typeof memoryStorage>) =>
		db.db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all();

	it('records its owner, who birthed it, and its jurisdiction with the birth', () => {
		expect(store.owner()).toEqual({
			organizationId: 'org-a',
			bornBy: 'user:alice',
			jurisdiction: null
		});
	});

	it('stores nothing when a name that was never born is woken and asked who owns it', () => {
		const unborn = memoryStorage();
		const home = new AgentStore(unborn);

		expect(home.wake()).toBe(false);
		expect(home.isBorn()).toBe(false);
		expect(tables(unborn)).toEqual([]);
	});

	it('creates its schema on birth, and wakes up to date afterwards', async () => {
		const fresh = memoryStorage();
		const home = new AgentStore(fresh);
		await home.birth(birth);

		expect(new AgentStore(fresh).wake()).toBe(true);
		expect(fresh.db.prepare(`SELECT value FROM meta WHERE key = 'schema_version'`).get()).toEqual({
			value: schemaVersion
		});
	});

	it('adopts the owner of a home born before stage 4, once, with a grant receipt', async () => {
		const old = memoryStorage();
		const home = new AgentStore(old, () => `old-${String(++ids).padStart(4, '0')}`);
		home.migrate(5);
		old.db
			.exec(`INSERT INTO profile (agent_id, name, purpose, version, born_at, updated_at, discoverable)
			VALUES ('agent-9', 'Old', 'Was here first', 1, 0, 0, 1)`);
		home.migrate();
		expect(home.owner()).toBe('unowned');

		const owner = { organizationId: 'org-z', bornBy: 'user:zed', jurisdiction: null };
		const receipt = await home.adopt(owner, t0);

		expect(home.owner()).toEqual(owner);
		expect(receipt).toMatchObject({
			verb: 'grant',
			target: 'agent:agent-9/owner',
			actor: 'platform:directory'
		});
		expect(await home.adopt({ ...owner, organizationId: 'org-evil' }, t0)).toBeNull();
		expect(home.owner()).toEqual(owner);
		expect(home.trail(null, 10).items.map((r) => r.target)).toEqual(['agent:agent-9/owner']);
	});

	it('never adopts over an owner it already has, or for a home never born', async () => {
		expect(
			await store.adopt({ organizationId: 'org-b', bornBy: 'user:b', jurisdiction: null }, t0)
		).toBeNull();
		expect(store.owner()).toMatchObject({ organizationId: 'org-a' });

		const unborn = memoryStorage();
		const home = new AgentStore(unborn);
		home.migrate();
		expect(
			await home.adopt({ organizationId: 'org-b', bornBy: 'user:b', jurisdiction: null }, t0)
		).toBeNull();
		expect(home.owner()).toBeNull();
	});
});

describe('migrations', () => {
	it('brings a home born before versioning up to date without losing it', async () => {
		const legacy = memoryStorage();
		// The stage 1 schema exactly as it shipped: no meta table, no discoverable column.
		legacy.db.exec(`
			CREATE TABLE profile (agent_id TEXT PRIMARY KEY, handle TEXT NOT NULL, name TEXT NOT NULL,
				purpose TEXT NOT NULL, version INTEGER NOT NULL, born_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
			CREATE TABLE receipt (id TEXT PRIMARY KEY, actor TEXT NOT NULL, verb TEXT NOT NULL, target TEXT NOT NULL,
				target_version INTEGER NOT NULL, result TEXT NOT NULL, content_hash TEXT NOT NULL, occurred_at INTEGER NOT NULL,
				cause_id TEXT REFERENCES receipt(id), root_cause_id TEXT NOT NULL, depth INTEGER NOT NULL,
				witness TEXT NOT NULL, signature TEXT);
			CREATE INDEX receipt_occurred_at_idx ON receipt (occurred_at);
			INSERT INTO profile VALUES ('agent-9', 'old', 'Old', 'Was here first', 1, 0, 0);
		`);

		const upgraded = new AgentStore(legacy);
		upgraded.migrate();

		expect(upgraded.profile()).toMatchObject({
			agentId: 'agent-9',
			address: 'agent:agent-9',
			name: 'Old',
			version: 1,
			discoverable: true
		});
		expect(legacy.db.prepare(`SELECT value FROM meta WHERE key = 'schema_version'`).get()).toEqual({
			value: schemaVersion
		});
	});
});

describe('a home', () => {
	it('is discoverable from birth', () => {
		expect(store.profile()).toMatchObject({ version: 1, discoverable: true });
	});

	it('amends in one transaction: profile, version, receipt, and outbox', async () => {
		const amended = await store.amend({
			amendment: { purpose: 'Find allotments', discoverable: false },
			actor: 'user:bob',
			at: at(5)
		});

		expect(amended?.profile).toMatchObject({
			name: 'Scout',
			purpose: 'Find allotments',
			discoverable: false,
			version: 2
		});
		expect(amended?.receipt).toMatchObject({
			verb: 'update',
			actor: 'user:bob',
			target: 'agent:agent-1',
			targetVersion: 2,
			depth: 0
		});
		expect(store.profile()).toEqual(amended?.profile);
		expect(store.pending()).toEqual([
			{
				id: expect.any(String),
				kind: 'listing',
				projection: { agentId: 'agent-1', name: 'Scout', purpose: 'Find allotments', version: 2 }
			}
		]);
	});

	it('forgets an outbox item only once it is delivered', async () => {
		await store.amend({ amendment: { name: 'A' }, actor: 'user:bob', at: at(1) });
		await store.amend({ amendment: { name: 'B' }, actor: 'user:bob', at: at(2) });

		const [first, second] = store.pending();
		expect(
			[first, second].map((item) => item.kind === 'listing' && item.projection.version)
		).toEqual([2, 3]);

		store.delivered(first.id);
		expect(store.pending()).toEqual([second]);
	});

	it('hashes each version differently, so a reader can tell the constitution changed', async () => {
		const amended = await store.amend({
			amendment: { name: 'Scout II' },
			actor: 'user:bob',
			at: at(1)
		});
		const [, born] = store.trail(null, 10).items;
		expect(amended?.receipt.contentHash).not.toBe(born.contentHash);
	});

	it('refuses to amend a home that was never born', async () => {
		const empty = new AgentStore(memoryStorage());
		empty.migrate();
		expect(await empty.amend({ amendment: { name: 'X' }, actor: 'user:bob', at: t0 })).toBeNull();
	});
});

describe('the trail', () => {
	it('pages newest first with no gaps or repeats, including receipts in the same millisecond', async () => {
		for (let i = 1; i <= 4; i++) {
			await store.amend({ amendment: { name: `N${i}` }, actor: 'user:bob', at: at(i) });
		}
		// Two receipts at the same instant: the id breaks the tie.
		await store.amend({ amendment: { name: 'same-1' }, actor: 'user:bob', at: at(9) });
		await store.amend({ amendment: { name: 'same-2' }, actor: 'user:bob', at: at(9) });

		const seen: string[] = [];
		let cursor: string | null = null;
		let pages = 0;
		do {
			const page = store.trail(cursor, 2);
			seen.push(...page.items.map((receipt) => receipt.id));
			cursor = page.next;
			pages++;
		} while (cursor);

		const all = store.trail(null, 100).items.map((receipt) => receipt.id);
		expect(all).toHaveLength(8); // birth, the owner's address, and 6 amendments
		expect(seen).toEqual(all);
		expect(pages).toBe(4);
		expect(store.trail(null, 100).items.at(-1)?.verb).toBe('create');
	});

	it('ends with a null cursor', () => {
		const page = store.trail(null, 10);
		expect(page.items).toHaveLength(2); // birth and the owner's address
		expect(page.next).toBeNull();
	});

	it('treats a tampered cursor as the first page', () => {
		expect(decodeCursor('garbage')).toBeNull();
		expect(store.trail('garbage', 10).items).toHaveLength(2);
	});
});

describe('a conversation', () => {
	const send = (body: string, clientId: string, minutes = 1, author = 'user:alice') =>
		store.post({ draft: { body, clientId }, author, at: at(minutes) });

	async function posted(body = 'hello', clientId = 'c-1') {
		const result = await send(body, clientId);
		if (!result || result === 'conflict') throw new Error('expected a stored message');
		return result;
	}

	it('stores a message once, delivered, with a post receipt by its author', async () => {
		const sent = await posted('Find me an allotment forum');

		expect(sent.message).toEqual({
			id: expect.any(String),
			agent: 'agent:agent-1',
			author: 'user:alice',
			body: 'Find me an allotment forum',
			createdAt: at(1),
			causeId: null,
			status: 'delivered',
			reason: null,
			clientId: 'c-1',
			cursor: expect.any(String)
		});
		expect(sent.receipt).toMatchObject({
			actor: 'user:alice',
			verb: 'post',
			target: `agent:agent-1/message/${sent.message.id}`,
			targetVersion: 1,
			result: 'ok',
			causeId: null,
			depth: 0,
			contentHash: expect.stringMatching(/^sha256:/)
		});
		expect(store.trail(null, 1).items[0]).toEqual(sent.receipt);
	});

	it('hands the stored message on to be answered, through the outbox', async () => {
		const sent = await posted();

		expect(store.pending()).toEqual([
			{ id: expect.any(String), kind: 'turn', messageId: sent.message.id, rows: expect.any(Number) }
		]);
		expect(store.turnFor(sent.message.id)).toEqual({
			agentId: 'agent-1',
			agent: 'agent:agent-1',
			name: 'Scout',
			purpose: 'Find forums',
			messageId: sent.message.id,
			author: 'user:alice',
			body: 'hello',
			receivedAt: at(1),
			homeRows: 0
		});
	});

	it('answers a retry with the same clientId with the original message and receipt', async () => {
		const first = await send('hello', 'c-1', 1);
		const retry = await send('hello', 'c-1', 2);

		expect(retry).toEqual(first);
		expect(store.messages(null, 10).items).toHaveLength(1);
		expect(store.trail(null, 10).items.filter((receipt) => receipt.verb === 'post')).toHaveLength(
			1
		);
		expect(store.pending()).toHaveLength(1);
	});

	it('refuses a reused clientId with a different body, and writes nothing', async () => {
		await posted();
		expect(await send('something else', 'c-1')).toBe('conflict');
		expect(store.messages(null, 10).items).toHaveLength(1);
	});

	it("scopes clientIds to their author, so two people's ids never collide", async () => {
		await send('hello', 'c-1', 1, 'user:alice');
		await send('hello', 'c-1', 1, 'user:bob');
		expect(store.messages(null, 10).items.map((message) => message.author)).toEqual([
			'user:alice',
			'user:bob'
		]);
	});

	it('refuses to post to a home that was never born', async () => {
		const empty = new AgentStore(memoryStorage());
		empty.migrate();
		expect(
			await empty.post({ draft: { body: 'hi', clientId: 'c' }, author: 'user:a', at: t0 })
		).toBeNull();
	});

	it("answers with a reply caused by the owner's message, and marks the message answered", async () => {
		const sent = await posted();

		const settled = await store.settle(
			sent.message.id,
			{ kind: 'answered', body: 'received' },
			at(2)
		);

		expect(settled?.message).toMatchObject({ id: sent.message.id, status: 'answered' });
		expect(settled?.reply).toMatchObject({
			agent: 'agent:agent-1',
			author: 'agent:agent-1',
			body: 'received',
			causeId: sent.message.id,
			status: 'delivered',
			clientId: null,
			createdAt: at(2)
		});
		expect(store.trail(null, 1).items[0]).toMatchObject({
			actor: 'agent:agent-1',
			verb: 'post',
			target: `agent:agent-1/message/${settled?.reply?.id}`,
			result: 'ok',
			causeId: sent.receipt.id,
			rootCauseId: sent.receipt.id,
			depth: 1
		});
	});

	it('settles once: a redelivered outcome changes nothing', async () => {
		const sent = await posted();
		const answer = { kind: 'answered', body: 'received' } as const;

		await store.settle(sent.message.id, answer, at(2));
		const again = await store.settle(sent.message.id, answer, at(3));

		expect(again).toMatchObject({ message: { status: 'answered' }, reply: null });
		expect(store.messages(null, 10).items).toHaveLength(2);
		expect(store.turnFor(sent.message.id)).toBeNull();
	});

	it('records a refusal with its reason and a refused receipt, and no reply', async () => {
		const sent = await posted();

		const settled = await store.settle(
			sent.message.id,
			{ kind: 'refused', reason: 'Daily model budget used.' },
			at(2)
		);

		expect(settled).toMatchObject({
			message: { status: 'refused', reason: 'Daily model budget used.' },
			reply: null
		});
		expect(store.trail(null, 1).items[0]).toMatchObject({
			actor: 'agent:agent-1',
			result: 'refused',
			target: `agent:agent-1/message/${sent.message.id}`,
			causeId: sent.receipt.id,
			depth: 1
		});
	});

	it('marks a message thinking while an answer is on its way, and only from delivered', async () => {
		const sent = await posted();

		store.markThinking(sent.message.id);
		expect(store.messages(null, 10).items[0]).toMatchObject({ status: 'thinking' });

		await store.settle(sent.message.id, { kind: 'answered', body: 'ok' }, at(2));
		store.markThinking(sent.message.id);
		expect(
			store.messages(null, 10).items.find((message) => message.id === sent.message.id)
		).toMatchObject({ status: 'answered' });
	});
});

describe('the change feed', () => {
	it('returns what changed after a cursor, oldest first, including a status change', async () => {
		const sent = await store.post({
			draft: { body: 'hello', clientId: 'c-1' },
			author: 'user:alice',
			at: at(1)
		});
		if (!sent || sent === 'conflict') throw new Error('expected a stored message');
		expect(store.messages(null, 10)).toEqual({ items: [sent.message], next: null });

		await store.settle(sent.message.id, { kind: 'answered', body: 'received' }, at(2));
		const caughtUp = store.messages(sent.message.cursor, 10);

		// The owner's message comes back with its new status and a new cursor, then the reply.
		expect(caughtUp.items.map((message) => [message.author, message.status])).toEqual([
			['user:alice', 'answered'],
			['agent:agent-1', 'delivered']
		]);
		expect(caughtUp.items[0].cursor).not.toBe(sent.message.cursor);
		expect(store.messages(caughtUp.items[1].cursor, 10)).toEqual({ items: [], next: null });
	});

	it('pages with no gaps or repeats', async () => {
		for (let i = 1; i <= 5; i++) {
			await store.post({
				draft: { body: `m${i}`, clientId: `c-${i}` },
				author: 'user:alice',
				at: at(1) // the same millisecond: order comes from the feed, not the clock
			});
		}

		const bodies: string[] = [];
		let cursor: string | null = null;
		let pages = 0;
		do {
			const page = store.messages(cursor, 2);
			bodies.push(...page.items.map((message) => message.body));
			cursor = page.next;
			pages++;
		} while (cursor);

		expect(bodies).toEqual(['m1', 'm2', 'm3', 'm4', 'm5']);
		expect(pages).toBe(3);
	});

	it('treats a tampered cursor as the start', async () => {
		await store.post({ draft: { body: 'hi', clientId: 'c' }, author: 'user:a', at: at(1) });
		expect(store.messages('garbage', 10).items).toHaveLength(1);
	});
});

describe('delivering the outbox', () => {
	const projections: unknown[] = [];
	const directory = {
		project: async (projection: unknown) => {
			projections.push(projection);
		}
	};
	const now = () => at(30);
	const post = (clientId: string) =>
		store.post({ draft: { body: 'hello', clientId }, author: 'user:alice', at: at(1) });

	beforeEach(() => {
		projections.length = 0;
	});

	it('answers each stored message once with the placeholder, and forgets the item', async () => {
		await store.amend({ amendment: { name: 'Scout II' }, actor: 'user:bob', at: at(1) });
		await post('c-1');

		await deliverOutbox(store, { directory, turns: placeholderTurns, now });

		expect(projections).toHaveLength(1);
		expect(store.pending()).toEqual([]);
		expect(store.messages(null, 10).items.map((message) => [message.status, message.body])).toEqual(
			[
				['answered', 'hello'],
				['delivered', placeholderReply]
			]
		);
	});

	it('is harmless when a turn is delivered twice', async () => {
		const sent = await post('c-1');
		if (!sent || sent === 'conflict') throw new Error('expected a stored message');
		const begun: string[] = [];
		const turns: Turns = {
			begin: async (turn) => {
				begun.push(turn.messageId);
				return { kind: 'answered', body: 'received' };
			},
			act: async () => {}
		};

		await deliverOutbox(store, { directory, turns, now });
		// A crash after settling but before forgetting would leave the item behind: put it back.
		storage.db
			.prepare(`INSERT INTO outbox (id, kind, payload, created_at) VALUES ('again', 'turn', ?, 0)`)
			.run(JSON.stringify({ messageId: sent.message.id }));
		await deliverOutbox(store, { directory, turns, now });

		expect(begun).toEqual([sent.message.id]);
		expect(store.messages(null, 10).items).toHaveLength(2);
	});

	it('marks the message thinking when the answer will come later', async () => {
		await post('c-1');

		await deliverOutbox(store, {
			directory,
			turns: { begin: async () => null, act: async () => {} },
			now
		});

		expect(store.messages(null, 10).items.map((message) => message.status)).toEqual(['thinking']);
		expect(store.pending()).toEqual([]);
	});

	it('keeps a turn that could not be handed on, thinking, to try again', async () => {
		await post('c-1');
		const failing: Turns = {
			begin: async () => {
				throw new Error('queue unavailable');
			},
			act: async () => {}
		};

		await expect(deliverOutbox(store, { directory, turns: failing, now })).rejects.toThrow(
			'queue unavailable'
		);
		expect(store.pending()).toHaveLength(1);
		// Stage 6: the message is marked thinking before it is handed on, so the rows that wrote are
		// counted in the turn message. A retry hands it on from there.
		expect(store.messages(null, 10).items[0]).toMatchObject({ status: 'thinking' });
	});
});

describe('mail addresses', () => {
	const issue = (id: string, minutes: number) => ({
		id,
		localPart: `scout.${id.padStart(16, '0')}`,
		givenTo: 'list:gardening',
		label: null,
		policy: { accept: 'sender' as const, sender: 'news@example.com' },
		until: null,
		actor: 'user:alice',
		at: at(minutes)
	});

	it("records the owner's address with the birth, granted as part of it", () => {
		const [grant, born] = store.trail(null, 10).items;
		expect(store.address('addr-owner')).toMatchObject({
			localPart: 'scout.0000000000000000',
			givenTo: 'user:alice',
			policy: { accept: 'anyone' },
			revokedAt: null
		});
		expect(grant).toMatchObject({
			verb: 'grant',
			target: 'agent:agent-1/address/addr-owner',
			causeId: born.id,
			depth: 1
		});
	});

	it('issues an address with a grant receipt, once, however often it is asked', async () => {
		const first = await store.issueAddress(issue('a2', 1));
		const again = await store.issueAddress(issue('a2', 2));

		expect(first?.address).toMatchObject({
			id: 'a2',
			givenTo: 'list:gardening',
			policy: { accept: 'sender', sender: 'news@example.com' },
			issuedAt: at(1)
		});
		expect(first?.receipt).toMatchObject({ verb: 'grant', actor: 'user:alice', causeId: null });
		expect(again).toEqual(first);
	});

	it('lists every address newest first, revoked ones included', async () => {
		await store.issueAddress(issue('a2', 1));
		await store.issueAddress(issue('a3', 2));
		await store.revokeAddress('a2', { actor: 'user:alice', at: at(3) });

		expect(store.addresses(null, 10).items.map((a) => [a.id, a.revokedAt])).toEqual([
			['a3', null],
			['a2', at(3)],
			['addr-owner', null]
		]);
		const firstPage = store.addresses(null, 1);
		expect(store.addresses(firstPage.next, 10).items.map((a) => a.id)).toEqual([
			'a2',
			'addr-owner'
		]);
	});

	it('revokes once, with a receipt, and answers a second revocation with nothing new', async () => {
		await store.issueAddress(issue('a2', 1));

		const revoked = await store.revokeAddress('a2', { actor: 'user:bob', at: at(2) });
		const again = await store.revokeAddress('a2', { actor: 'user:bob', at: at(3) });

		expect(revoked?.receipt).toMatchObject({
			verb: 'revoke',
			actor: 'user:bob',
			target: 'agent:agent-1/address/a2'
		});
		expect(again).toEqual({ address: revoked?.address, receipt: null });
		expect(store.address('a2')?.revokedAt).toEqual(at(2));
		expect(await store.revokeAddress('nope', { actor: 'user:bob', at: at(4) })).toBeNull();
	});
});
