import { describe, expect, it } from 'vitest';

import { itemIdOf } from '../../domain/item';
import type { ActionTurn, Turns } from '../../ports/turns';
import { AgentStore, type AgentStorage, schemaVersion } from './agent-store';
import { deliverOutbox } from './deliver-outbox';
import { memoryStorage } from './memory-storage.testing';

// Home migration 8 (agents stage 9): the item's id becomes its redelivery key, `item_external_idx`
// goes, and a partial index keeps the check for items stored before it. Each home migrates itself
// when it next wakes, from whatever version it is at: production's homes are at 5, stage 6's at 7.

type Db = ReturnType<typeof memoryStorage>['db'];

async function sha256(text: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
	return `sha256:${Buffer.from(digest).toString('hex')}`;
}

/** The entity upsert stage 6 ran for every item, so stored counters are what stage 6 left. */
function stage6Entities(
	db: Db,
	item: { author: string; locale: string; at: number },
	to: string[]
) {
	for (const key of new Set([item.author, item.locale, ...to])) {
		db.prepare(
			`INSERT INTO entity (key, label, first_seen, last_seen, items) VALUES (?, NULL, ?, ?, 1)
			 ON CONFLICT (key) DO UPDATE SET
				label = COALESCE(excluded.label, label),
				last_seen = MAX(last_seen, excluded.last_seen),
				items = items + 1`
		).run(key, item.at, item.at);
	}
}

const tableRows = (db: Db, table: string, columns = '*') =>
	db.prepare(`SELECT ${columns} FROM ${table} ORDER BY 1, 2`).all();

const indexNames = (db: Db) =>
	(
		db
			.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'item'`)
			.all() as {
			name: string;
		}[]
	).map((row) => row.name);

const metaValue = (db: Db, key: string) =>
	(db.prepare(`SELECT value FROM meta WHERE key = ?`).get(key) as { value: number } | undefined)
		?.value;

/** A `meta` value as stored: recall's watermark is JSON text. */
const rawMeta = (db: Db, key: string) =>
	(db.prepare(`SELECT value FROM meta WHERE key = ?`).get(key) as { value: unknown } | undefined)
		?.value;

const receiptColumns = `id, actor, verb, target, target_version, result, content_hash, occurred_at,
	cause_id, root_cause_id, depth, witness, signature`;

/**
 * A home as production holds it (migration 5): chat with a reply, a message still waiting with its
 * `turn` outbox row, an email, a webhook item, issued addresses, receipts, and entity counters.
 */
async function productionHome() {
	const storage = memoryStorage();
	const store = new AgentStore(storage);
	store.migrate(5);
	const db = storage.db;
	const hello = await sha256('Find me an allotment forum');
	const waiting = await sha256('Any news?');
	db.exec(`
		INSERT INTO profile (agent_id, name, purpose, version, born_at, updated_at, discoverable)
		VALUES ('agent-1', 'Scout', 'Find forums', 1, 0, 0, 1);
		INSERT INTO receipt (${receiptColumns}) VALUES
			('r-birth', 'user:sam', 'create', 'agent:agent-1', 1, 'ok', 'h', 0, NULL, 'r-birth', 0, 'platform', NULL),
			('r-addr', 'user:sam', 'grant', 'agent:agent-1/address/addr-owner', 1, 'ok', 'h', 0, 'r-birth', 'r-birth', 1, 'platform', NULL),
			('r-addr2', 'user:sam', 'grant', 'agent:agent-1/address/addr-2', 1, 'ok', 'h', 500, NULL, 'r-addr2', 0, 'platform', NULL),
			('r-m1', 'user:sam', 'post', 'agent:agent-1/message/m1', 1, 'ok', '${hello}', 1000, NULL, 'r-m1', 0, 'platform', NULL),
			('r-m2', 'agent:agent-1', 'post', 'agent:agent-1/message/m2', 1, 'ok', 'h', 2000, 'r-m1', 'r-m1', 1, 'platform', NULL),
			('r-e1', 'person:bob@example.com', 'post', 'agent:agent-1/inbox/e1', 1, 'ok', 'sha256:e1', 3000, NULL, 'r-e1', 0, 'platform', NULL),
			('r-w1', 'hook:zapier', 'post', 'agent:agent-1/inbox/w1', 1, 'ok', 'sha256:w1', 4000, NULL, 'r-w1', 0, 'platform', NULL),
			('r-m3', 'user:sam', 'post', 'agent:agent-1/message/m3', 1, 'ok', '${waiting}', 5000, NULL, 'r-m3', 0, 'platform', NULL);
		INSERT INTO mail_address (id, local_part, given_to, label, accept, sender, until, issued_at, revoked_at, receipt_id) VALUES
			('addr-owner', 'scout.0000000000000000', 'user:sam', 'Owner', 'anyone', NULL, NULL, 0, NULL, 'r-addr'),
			('addr-2', 'scout.1111111111111111', 'person:bob@example.com', NULL, 'sender', 'bob@example.com', NULL, 500, 600, 'r-addr2');
		INSERT INTO item (id, channel, locale, author, trust, subject, body, content_hash, external_id, attachments, meta, received_at, cause_id, seq, status, reason, receipt_id) VALUES
			('m1', 'chat', 'chat:owner', 'user:sam', 'instruction', NULL, 'Find me an allotment forum', '${hello}', 'c-1', NULL, NULL, 1000, NULL, 2, 'answered', NULL, 'r-m1'),
			('m2', 'chat', 'chat:owner', 'agent:agent-1', 'content', NULL, 'received', 'h', NULL, NULL, NULL, 2000, 'm1', 3, 'delivered', NULL, 'r-m2'),
			('e1', 'email', 'email:<e1@example.com>', 'person:bob@example.com', 'content', 'Seeds', 'Any spare seed potatoes?', 'sha256:e1', '<e1@example.com>', '[{"key":"k","name":null,"type":"text/plain","size":1}]', '{"messageId":"<e1@example.com>"}', 3000, NULL, NULL, NULL, NULL, 'r-e1'),
			('w1', 'webhook', 'hook:zapier', 'hook:zapier', 'instruction', 'Welcome', 'Post a welcome', 'sha256:w1', 'evt_1', NULL, NULL, 4000, NULL, NULL, NULL, NULL, 'r-w1'),
			('m3', 'chat', 'chat:owner', 'user:sam', 'instruction', NULL, 'Any news?', '${waiting}', 'c-3', NULL, NULL, 5000, NULL, 4, 'delivered', NULL, 'r-m3');
		INSERT INTO edge (from_key, kind, to_key, item_id, created_at) VALUES
			('item:e1', 'sent-to', 'agent:agent-1', 'e1', 3000),
			('item:w1', 'mentions', 'place:allotment-swap', 'w1', 4000);
		INSERT INTO outbox (id, kind, payload, created_at) VALUES ('o-m3', 'turn', '{"messageId":"m3","rows":9}', 5000);
	`);
	stage6Entities(db, { author: 'user:sam', locale: 'chat:owner', at: 1000 }, []);
	stage6Entities(db, { author: 'agent:agent-1', locale: 'chat:owner', at: 2000 }, []);
	stage6Entities(
		db,
		{ author: 'person:bob@example.com', locale: 'email:<e1@example.com>', at: 3000 },
		['agent:agent-1']
	);
	stage6Entities(db, { author: 'hook:zapier', locale: 'hook:zapier', at: 4000 }, [
		'place:allotment-swap'
	]);
	stage6Entities(db, { author: 'user:sam', locale: 'chat:owner', at: 5000 }, []);
	return { storage, db };
}

/** What every table held, in the columns it had before the migration. */
function snapshot(db: Db) {
	return {
		receipt: tableRows(db, 'receipt', receiptColumns),
		item: tableRows(db, 'item'),
		mail_address: tableRows(db, 'mail_address'),
		edge: tableRows(db, 'edge'),
		// The columns every migration keeps: 11 adds recall's two beside them (recall R1).
		entity: tableRows(db, 'entity', 'key, label, first_seen, last_seen, items'),
		outbox: tableRows(db, 'outbox'),
		profile: tableRows(db, 'profile', 'agent_id, name, purpose, version, born_at, discoverable')
	};
}

const recordingTurns = () => {
	const begun: string[] = [];
	const acted: ActionTurn[] = [];
	const turns: Turns = {
		begin: async (turn) => {
			begun.push(turn.messageId);
			return null;
		},
		act: async (action) => {
			acted.push(action);
		}
	};
	return { begun, acted, turns };
};
const directory = { project: async () => {} };
const now = () => new Date(10_000);

describe('home migration 8, from production (migration 5)', () => {
	it('runs migrations 6, 7, and 8 in order and keeps every row', async () => {
		const { storage, db } = await productionHome();
		const before = snapshot(db);

		const store = new AgentStore(storage);
		expect(store.wake()).toBe(true);

		expect(metaValue(db, 'schema_version')).toBe(schemaVersion);
		expect(schemaVersion).toBe(12);
		expect(snapshot(db)).toEqual({
			...before,
			// Migration 7: the agent's own words are `self`.
			item: before.item.map((row) =>
				(row as { id: string }).id === 'm2' ? { ...row, trust: 'self' } : row
			)
		});
	});

	it('records the legacy bound and swaps the redelivery index for the partial one', async () => {
		const { storage, db } = await productionHome();
		new AgentStore(storage).wake();

		expect(metaValue(db, 'legacy_items_through')).toBe(5);
		expect(indexNames(db)).not.toContain('item_external_idx');
		expect(indexNames(db)).toContain('item_legacy_external_idx');
		const sql = (
			db.prepare(`SELECT sql FROM sqlite_master WHERE name = 'item_legacy_external_idx'`).get() as {
				sql: string;
			}
		).sql;
		expect(sql).toMatch(/WHERE external_id IS NOT NULL AND n <= 5$/);
	});

	it('still finds a chat message sent before the migration when its client retries', async () => {
		const { storage } = await productionHome();
		const store = new AgentStore(storage);
		store.wake();
		const written = store.rowsWritten;

		const retry = await store.post({
			draft: { body: 'Find me an allotment forum', clientId: 'c-1' },
			author: 'user:sam',
			at: new Date(9000)
		});

		expect(retry !== 'conflict' && retry?.message.id).toBe('m1');
		expect(store.rowsWritten).toBe(written);
		expect(
			await store.post({
				draft: { body: 'Something else', clientId: 'c-1' },
				author: 'user:sam',
				at: new Date(9000)
			})
		).toBe('conflict');
		expect(store.messages(null, 50).items).toHaveLength(3);
	});

	it('reads the legacy items through the partial index, with the bound as a literal', async () => {
		const { storage, db } = await productionHome();
		const store = new AgentStore(storage);
		store.wake();
		const from = storage.statements.length;

		await store.arrivedAs('<e1@example.com>', 'person:bob@example.com');

		const legacy = storage.statements.slice(from).find((s) => /n <= 5/.test(s.query));
		expect(legacy).toBeDefined();
		const plan = db.prepare(`EXPLAIN QUERY PLAN ${legacy!.query}`).all(...legacy!.bindings) as {
			detail: string;
		}[];
		expect(plan.map((step) => step.detail).join('\n')).toMatch(/item_legacy_external_idx/);
	});

	it('stops redelivered mail and webhooks from before the migration, writing nothing', async () => {
		const { storage } = await productionHome();
		const store = new AgentStore(storage);
		store.wake();
		const written = store.rowsWritten;

		const earlier = await store.arrivedAs('<e1@example.com>', 'person:bob@example.com');
		expect(earlier).toMatchObject({ item: { id: 'e1' }, receipt: { id: 'r-e1' }, duplicate: true });
		const again = await store.arrive({
			draft: {
				channel: 'email',
				locale: 'email:<e1@example.com>',
				author: 'person:bob@example.com',
				trust: 'content',
				subject: 'Seeds',
				body: 'Any spare seed potatoes?',
				contentHash: 'sha256:e1',
				externalId: '<e1@example.com>',
				attachments: [],
				meta: null,
				edges: []
			},
			at: new Date(9000)
		});
		expect(again).toMatchObject({ item: { id: 'e1' }, duplicate: true });
		const hook = await store.arrive({
			draft: {
				channel: 'webhook',
				locale: 'hook:zapier',
				author: 'hook:zapier',
				trust: 'instruction',
				subject: 'Welcome',
				body: 'Post a welcome',
				contentHash: 'sha256:w1',
				externalId: 'evt_1',
				attachments: [],
				meta: null,
				edges: []
			},
			at: new Date(9000)
		});
		expect(hook).toMatchObject({ item: { id: 'w1' }, duplicate: true });
		expect(store.rowsWritten).toBe(written);
	});

	it('gives a new item a derived id that never enters the legacy index', async () => {
		const { storage, db } = await productionHome();
		const store = new AgentStore(storage);
		store.wake();

		const sent = await store.post({
			draft: { body: 'New here', clientId: 'c-9' },
			author: 'user:sam',
			at: new Date(9000)
		});
		if (!sent || sent === 'conflict') throw new Error('expected a stored message');

		expect(sent.message.id).toBe(await itemIdOf('user:sam', 'c-9'));
		const legacy = db
			.prepare(
				`SELECT id FROM item INDEXED BY item_legacy_external_idx
				 WHERE external_id IS NOT NULL AND n <= 5 ORDER BY n`
			)
			.all() as { id: string }[];
		expect(legacy.map((row) => row.id)).toEqual(['m1', 'e1', 'w1', 'm3']);
		const retry = await store.post({
			draft: { body: 'New here', clientId: 'c-9' },
			author: 'user:sam',
			at: new Date(9001)
		});
		expect(retry).toEqual(sent);
	});

	it('delivers the waiting turn outbox row once, and the watermark then skips it', async () => {
		const { storage } = await productionHome();
		const store = new AgentStore(storage);
		store.wake();
		const { begun, turns } = recordingTurns();

		await deliverOutbox(store, { directory, turns, now });
		await deliverOutbox(store, { directory, turns, now });

		expect(begun).toEqual(['m3']);
		expect(store.pending()).toEqual([]);
		expect(store.messages(null, 50).items.find((m) => m.id === 'm3')?.status).toBe('thinking');
	});

	it("shows every entity with the same items and last seen that stage 6's counters held", async () => {
		const { storage, db } = await productionHome();
		const stored = new Map(
			(
				db.prepare(`SELECT key, last_seen, items FROM entity`).all() as {
					key: string;
					last_seen: number;
					items: number;
				}[]
			).map((row) => [row.key, row])
		);
		const store = new AgentStore(storage);
		store.wake();

		const shown = ['m1', 'm2', 'e1', 'w1', 'm3'].flatMap((id) => store.item(id)?.entities ?? []);
		expect(new Set(shown.map((entity) => entity.key))).toEqual(new Set(stored.keys()));
		for (const entity of shown) {
			const counter = stored.get(entity.key)!;
			expect([entity.key, entity.items, entity.lastSeen.getTime()]).toEqual([
				entity.key,
				counter.items,
				counter.last_seen
			]);
		}
	});
});

/** A home as stage 6 left it (migration 7): a public forum waiting for an admin. */
async function stage6Home() {
	const storage = memoryStorage();
	const store = new AgentStore(storage, undefined, () => '3f2a8c4e-1b2d-4e5f-8a9b-0c1d2e3f4a5b');
	store.migrate(7);
	const db = storage.db;
	const hello = await sha256('Create a public forum called Seed Library');
	const input = JSON.stringify({
		tool: 'create_forum',
		title: 'Seed Library',
		visibility: 'public'
	});
	db.exec(`
		INSERT INTO profile (agent_id, name, purpose, version, born_at, updated_at, discoverable,
			organization_id, born_by, jurisdiction)
		VALUES ('agent-1', 'Scout', 'Find forums', 1, 0, 0, 1, 'org-a', 'user:sam', NULL);
		INSERT INTO receipt (${receiptColumns}, action_id) VALUES
			('r-m1', 'user:sam', 'post', 'agent:agent-1/message/m1', 1, 'ok', '${hello}', 1000, NULL, 'r-m1', 0, 'platform', NULL, NULL),
			('r-m2', 'agent:agent-1', 'post', 'agent:agent-1/message/m2', 1, 'ok', 'h', 2000, 'r-m1', 'r-m1', 1, 'platform', NULL, NULL);
		INSERT INTO item (id, channel, locale, author, trust, body, content_hash, external_id, received_at, cause_id, seq, status, receipt_id) VALUES
			('m1', 'chat', 'chat:owner', 'user:sam', 'instruction', 'Create a public forum called Seed Library', '${hello}', 'c-1', 1000, NULL, 2, 'answered', 'r-m1'),
			('m2', 'chat', 'chat:owner', 'agent:agent-1', 'self', 'Scout needs an admin to approve this first', 'h', NULL, 2000, 'm1', 3, 'delivered', 'r-m2');
		INSERT INTO action (id, message_id, cause_receipt_id, initiator, tool, destination, visibility,
			input, input_hash, tainted, status, reason, result, receipt_id, created_at, updated_at)
		VALUES ('a1', 'm1', 'r-m1', 'user:sam', 'create_forum', 'place:3f2a8c4e-1b2d-4e5f-8a9b-0c1d2e3f4a5b',
			'public', '${input}', 'sha256:input', 0, 'awaiting_approval', NULL, NULL, NULL, 2000, 2000);
		INSERT INTO approval (id, action_id, reason, status, requested_at)
		VALUES ('p1', 'a1', 'public', 'pending', 2000);
	`);
	return { storage, db };
}

describe('home migration 8, from stage 6 (migration 7)', () => {
	it('keeps a pending approval, which still grants, runs once, and completes', async () => {
		const { storage } = await stage6Home();
		const store = new AgentStore(storage);
		store.wake();

		expect(store.approvals('pending', null, 10).items.map((view) => view.id)).toEqual(['p1']);
		const granted = store.resolveApproval('p1', {
			decision: 'grant',
			actor: 'user:sam',
			at: new Date(3000)
		});
		expect(granted).toMatchObject({ fresh: true, action: { id: 'a1', status: 'ready' } });

		const { begun, acted, turns } = recordingTurns();
		await deliverOutbox(store, { directory, turns, now });
		await deliverOutbox(store, { directory, turns, now });
		expect(acted.map((action) => action.actionId)).toEqual(['a1']);
		expect(begun).toEqual([]); // the message is settled; the watermark starts nothing

		const completed = await store.complete(
			'a1',
			{
				ok: true,
				result: {
					kind: 'created',
					placeId: '3f2a8c4e-1b2d-4e5f-8a9b-0c1d2e3f4a5b',
					placeReceiptId: 'place-r'
				}
			},
			'Created Seed Library',
			new Date(4000)
		);
		expect(completed?.action.status).toBe('completed');
	});

	it('finds the message by its old key on a retry', async () => {
		const { storage } = await stage6Home();
		const store = new AgentStore(storage);
		store.wake();

		const retry = await store.post({
			draft: { body: 'Create a public forum called Seed Library', clientId: 'c-1' },
			author: 'user:sam',
			at: new Date(9000)
		});
		expect(retry !== 'conflict' && retry?.message.id).toBe('m1');
	});
});

describe('home migration 8, interrupted', () => {
	it('keeps nothing it did when it fails partway, and the next wake runs it again', async () => {
		const { storage, db } = await stage6Home();
		let fail = true;
		const flaky: AgentStorage = {
			sql: {
				exec(query, ...bindings) {
					if (fail && /DROP INDEX item_external_idx/.test(query)) {
						throw new Error('the object was reset');
					}
					return storage.sql.exec(query, ...bindings);
				}
			},
			transactionSync: (closure) => storage.transactionSync(closure)
		};

		expect(() => new AgentStore(flaky).wake()).toThrow('the object was reset');
		expect(metaValue(db, 'schema_version')).toBe(7);
		expect(metaValue(db, 'legacy_items_through')).toBeUndefined();
		expect(indexNames(db)).toContain('item_external_idx');
		expect(indexNames(db)).not.toContain('item_legacy_external_idx');

		fail = false;
		new AgentStore(flaky).wake();
		expect(metaValue(db, 'schema_version')).toBe(schemaVersion);
		expect(metaValue(db, 'legacy_items_through')).toBe(2);
	});
});

describe('a home born after stage 9', () => {
	it('has the legacy bound 0, and no lookup ever reads the legacy index', async () => {
		const storage = memoryStorage();
		const store = new AgentStore(storage);
		await store.birth({
			agentId: 'agent-1',
			name: 'Scout',
			purpose: 'Find forums',
			owner: { organizationId: 'org-a', bornBy: 'user:sam', jurisdiction: null },
			actor: 'user:sam',
			bornAt: new Date(0),
			ownerAddress: {
				id: 'addr-owner',
				localPart: 'scout.0000000000000000',
				givenTo: 'user:sam',
				label: 'Owner',
				policy: { accept: 'anyone' },
				until: null,
				actor: 'user:sam',
				at: new Date(0)
			}
		});
		expect(metaValue(storage.db, 'legacy_items_through')).toBe(0);

		const post = () =>
			store.post({ draft: { body: 'hi', clientId: 'c-1' }, author: 'user:sam', at: new Date(1) });
		await post();
		await post();
		await store.arrivedAs('<x@example.com>', 'person:x@example.com');

		const lookups = storage.statements.filter((s) => /^\s*SELECT\b/.test(s.query));
		expect(lookups.some((s) => /FROM item\s+WHERE id = \?/.test(s.query))).toBe(true);
		expect(lookups.filter((s) => /\bn <= /.test(s.query))).toEqual([]);
	});
});

// Home migration 9 (agents stage 7): issued hooks. The secret every agent could have before stage 7
// becomes hook `legacy`, with content trust and the old scheme; nothing else is rewritten.

/** A webhook secret as stage 3–9 left it: the `secret` row and each rotation's `update` receipt. */
function withSecret(db: Db, rotations: { id: string; at: number; secret: string }[]) {
	for (const rotation of rotations) {
		db.prepare(
			`INSERT INTO receipt (${receiptColumns}) VALUES (?, 'user:sam', 'update',
			 'agent:agent-1/hook', 1, 'ok', 'sha256:x', ?, NULL, ?, 0, 'platform', NULL)`
		).run(rotation.id, rotation.at, rotation.id);
		db.prepare(
			`INSERT INTO secret (name, value, created_at) VALUES ('hook', ?, ?)
			 ON CONFLICT (name) DO UPDATE SET value = excluded.value, created_at = excluded.created_at`
		).run(rotation.secret, rotation.at);
	}
}

const legacySecret = 'ab'.repeat(32);
const hookRow = (db: Db) =>
	db.prepare(`SELECT * FROM hook`).all() as {
		id: string;
		given_to: string;
		trust: string;
		scheme: string;
		secret: string;
		issued_at: number;
		revoked_at: number | null;
		receipt_id: string;
		scope: string | null;
		daily_turns: number | null;
	}[];

async function legacySignature(body: string): Promise<string> {
	const key = await crypto.subtle.importKey(
		'raw',
		new TextEncoder().encode(legacySecret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign']
	);
	const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
	return Buffer.from(mac).toString('hex');
}

describe('home migration 9', () => {
	it.each([5, 7, 8])(
		'copies the secret of a home at version %i into hook legacy, content, citing its last rotation',
		async (version) => {
			const { storage, db } = version === 7 ? await stage6Home() : await productionHome();
			if (version === 8) new AgentStore(storage).migrate(8);
			withSecret(db, [
				{ id: 'r-rot1', at: 6000, secret: 'cd'.repeat(32) },
				{ id: 'r-rot2', at: 7000, secret: legacySecret }
			]);
			const before = snapshot(db);

			new AgentStore(storage).wake();

			expect(metaValue(db, 'schema_version')).toBe(schemaVersion);
			expect(hookRow(db)).toEqual([
				{
					id: 'legacy',
					given_to: 'legacy',
					label: 'Webhook from before stage 7',
					trust: 'content',
					scope: null,
					daily_turns: null,
					scheme: 'legacy',
					secret: legacySecret,
					issued_at: 7000,
					revoked_at: null,
					receipt_id: 'r-rot2'
				}
			]);
			// Nothing is rewritten, and the old secret row stays for a rollback to read.
			const after = snapshot(db);
			expect(after.receipt).toEqual(before.receipt);
			expect(after.edge).toEqual(before.edge);
			expect(
				db.prepare(`SELECT value FROM secret WHERE name = 'hook'`).get() as { value: string }
			).toEqual({ value: legacySecret });
		}
	);

	it.each([5, 7, 8])(
		'adds an empty hook table to a home at version %i with no secret',
		async (v) => {
			const { storage, db } = v === 7 ? await stage6Home() : await productionHome();
			if (v === 8) new AgentStore(storage).migrate(8);
			new AgentStore(storage).wake();
			expect(metaValue(db, 'schema_version')).toBe(schemaVersion);
			expect(hookRow(db)).toEqual([]);
		}
	);

	it('keeps the items the old secret stored as they were: instruction, and never a turn', async () => {
		const { storage, db } = await productionHome();
		withSecret(db, [{ id: 'r-rot1', at: 6000, secret: legacySecret }]);
		const store = new AgentStore(storage);
		store.wake();

		const w1 = store.item('w1')!.item;
		expect([w1.trust, w1.status]).toEqual(['instruction', null]);
		const { begun, turns } = recordingTurns();
		await deliverOutbox(store, { directory, turns, now });
		expect(begun).toEqual(['m3']); // the waiting chat message; never the webhook item
	});

	it('takes a delivery at the old URL signed the old way as content, and a redelivery as the same item', async () => {
		const { storage, db } = await productionHome();
		withSecret(db, [{ id: 'r-rot1', at: 6000, secret: legacySecret }]);
		const store = new AgentStore(storage);
		store.wake();
		const legacy = async (body: string) =>
			store.receiveHook(
				{
					hookId: null,
					delivery: { scheme: 'legacy', signature: await legacySignature(body), body },
					at: new Date(9000)
				},
				new Date(9000)
			);

		// The same id and source as the item stored before the deploy: the same item, nothing written.
		const written = store.rowsWritten;
		const again = await legacy(JSON.stringify({ id: 'evt_1', source: 'zapier', text: 'Hi' }));
		expect(again).toMatchObject({ ok: true, arrived: { item: { id: 'w1' }, duplicate: true } });
		expect(store.rowsWritten).toBe(written);

		const fresh = await legacy(JSON.stringify({ id: 'evt_2', source: 'zapier', text: 'Hi' }));
		expect(fresh).toMatchObject({
			ok: true,
			capped: false,
			hook: { id: 'legacy', trust: 'content' },
			arrived: {
				duplicate: false,
				item: { author: 'hook:zapier', trust: 'content', status: null, channel: 'webhook' }
			}
		});
	});

	it('answers the old URL with not found when the home never had a secret', async () => {
		const { storage } = await productionHome();
		const store = new AgentStore(storage);
		store.wake();
		expect(
			await store.receiveHook(
				{
					hookId: null,
					delivery: { scheme: 'legacy', signature: 'aa', body: '{}' },
					at: new Date(9000)
				},
				new Date(9000)
			)
		).toEqual({ ok: false, reason: 'hook_not_found' });
	});

	it('keeps nothing when it fails partway, and the next wake runs it again', async () => {
		const { storage, db } = await productionHome();
		withSecret(db, [{ id: 'r-rot1', at: 6000, secret: legacySecret }]);
		new AgentStore(storage).migrate(8);
		let fail = true;
		const flaky: AgentStorage = {
			sql: {
				exec(query, ...bindings) {
					if (fail && /INSERT INTO hook/.test(query)) throw new Error('the object was reset');
					return storage.sql.exec(query, ...bindings);
				}
			},
			transactionSync: (closure) => storage.transactionSync(closure)
		};

		expect(() => new AgentStore(flaky).wake()).toThrow('the object was reset');
		expect(metaValue(db, 'schema_version')).toBe(8);
		expect(
			db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'hook'`).all()
		).toEqual([]);

		fail = false;
		new AgentStore(flaky).wake();
		expect(metaValue(db, 'schema_version')).toBe(schemaVersion);
		expect(hookRow(db).map((row) => row.id)).toEqual(['legacy']);
	});
});

const indexColumns = (db: Db, index: string) =>
	(
		db.prepare(`SELECT name FROM pragma_index_info(?) ORDER BY seqno`).all(index) as {
			name: string;
		}[]
	).map((row) => row.name);

describe('home migration 10 (the scan budget)', () => {
	it.each([5, 7, 9])(
		'adds the approval index and extends the edge index of a home at version %i, keeping every row',
		async (version) => {
			const { storage, db } = version === 7 ? await stage6Home() : await productionHome();
			if (version === 9) new AgentStore(storage).migrate(9);
			const before = snapshot(db);
			const approvals = version === 5 ? [] : tableRows(db, 'approval');

			new AgentStore(storage).wake();

			expect(metaValue(db, 'schema_version')).toBe(schemaVersion);
			expect(schemaVersion).toBe(12);
			expect(indexColumns(db, 'approval_requested_idx')).toEqual(['requested_at', 'id']);
			expect(indexColumns(db, 'edge_to_idx')).toEqual(['to_key', 'kind', 'created_at']);
			const after = snapshot(db);
			expect(after.edge).toEqual(before.edge);
			expect(after.entity).toEqual(before.entity);
			expect(after.receipt).toEqual(before.receipt);
			expect(tableRows(db, 'approval')).toEqual(approvals);
		}
	);

	it('lists the same approvals, every page and status, before and after', async () => {
		const { storage, db } = await stage6Home();
		const store = new AgentStore(storage);
		store.migrate(9);
		// Before: the approvals as the table holds them, newest first (the listing reads columns
		// that later migrations add, so it is read after them).
		const listed = (status: string | null) =>
			(
				db
					.prepare(
						`SELECT id, status FROM approval WHERE ? IS NULL OR status = ?
						 ORDER BY requested_at DESC, id DESC`
					)
					.all(status, status) as { id: string; status: string }[]
			).map((row) => [row.id, row.status]);
		const before = [null, 'pending', 'granted'].map(listed);

		store.migrate();
		expect(
			[null, 'pending', 'granted'].map((status) =>
				store
					.approvals(status as 'pending' | 'granted' | null, null, 10)
					.items.map((view) => [view.id, view.status])
			)
		).toEqual(before);
	});

	it('keeps nothing when it fails partway, and the next wake runs it again', async () => {
		const { storage, db } = await productionHome();
		new AgentStore(storage).migrate(9);
		let fail = true;
		const flaky: AgentStorage = {
			sql: {
				exec(query, ...bindings) {
					if (fail && /CREATE INDEX edge_to_idx/.test(query))
						throw new Error('the object was reset');
					return storage.sql.exec(query, ...bindings);
				}
			},
			transactionSync: (closure) => storage.transactionSync(closure)
		};

		expect(() => new AgentStore(flaky).wake()).toThrow('the object was reset');
		expect(metaValue(db, 'schema_version')).toBe(9);
		expect(indexColumns(db, 'edge_to_idx')).toEqual(['to_key', 'kind']);
		expect(indexColumns(db, 'approval_requested_idx')).toEqual([]);

		fail = false;
		new AgentStore(flaky).wake();
		expect(metaValue(db, 'schema_version')).toBe(schemaVersion);
		expect(indexColumns(db, 'edge_to_idx')).toEqual(['to_key', 'kind', 'created_at']);
	});
});

// Home migration 11 (recall R1): `entity` gains an id (given when recall first names a node) and a
// hub mark, the always-hubs are marked, the recall tables are created empty, and both watermarks
// start past everything already stored.

const recallTables = ['alias', 'claim', 'mention', 'read_ptr', 'extraction', 'day_n'];

/** Every table but `entity` and `meta`, whole: what migration 11 must not move. */
function untouched(db: Db) {
	return Object.fromEntries(
		['receipt', 'item', 'mail_address', 'edge', 'outbox', 'profile', 'action', 'approval', 'hook']
			.filter((table) =>
				db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table)
			)
			.map((table) => [table, tableRows(db, table)])
	);
}

describe('home migration 11 (recall)', () => {
	it.each([
		['production, adopted (migration 5)', productionHome],
		['stage 6, with an action (migration 7)', stage6Home]
	])('adds an id and a hub mark to entity, keeping every row: %s', async (_, home) => {
		const { storage, db } = await home();
		new AgentStore(storage).migrate(10);
		db.exec(`UPDATE profile SET organization_id = 'org-a', born_by = 'user:sam'`);
		// Stage 6's fixture stored no entity rows; give it the ones its two items name.
		db.exec(`INSERT OR IGNORE INTO entity (key, label, first_seen, last_seen, items) VALUES
				('user:sam', 'Sam', 1000, 1000, 1), ('chat:owner', NULL, 1000, 2000, 2),
				('agent:agent-1', NULL, 2000, 2000, 1)`);
		const kept = 'key, label, first_seen, last_seen, items';
		const before = {
			entity: tableRows(db, 'entity', kept),
			rest: untouched(db),
			newest: (db.prepare(`SELECT MAX(n) AS n FROM item`).get() as { n: number }).n
		};

		new AgentStore(storage).migrate(11);

		expect(metaValue(db, 'schema_version')).toBe(11);
		expect(tableRows(db, 'entity', kept)).toEqual(before.entity);
		const nodes = db.prepare(`SELECT key, id, hub FROM entity ORDER BY key`).all() as {
			key: string;
			id: number | null;
			hub: number;
		}[];
		expect(nodes.length).toBeGreaterThan(0);
		for (const node of nodes) {
			// No id until recall names the node; the owner and the agent are always-hubs.
			expect(node).toEqual({
				key: node.key,
				id: null,
				hub: ['user:sam', 'agent:agent-1'].includes(node.key) ? 1 : 0
			});
		}
		const columns = (
			db.prepare(`SELECT name FROM pragma_table_info('entity')`).all() as { name: string }[]
		).map((column) => column.name);
		expect(columns).toEqual(['key', 'label', 'first_seen', 'last_seen', 'items', 'id', 'hub']);
		expect(indexColumns(db, 'entity_id_idx')).toEqual(['id']);

		for (const table of recallTables) {
			expect([table, tableRows(db, table)]).toEqual([table, []]);
		}
		expect(indexColumns(db, 'claim_opf_idx')).toEqual(['o', 'p', 'valid_from']);
		expect(indexColumns(db, 'read_place_idx')).toEqual(['place']);
		// Everything stored before recall is the backlog: neither watermark hands it on.
		expect({
			interpreted: metaValue(db, 'interpreted_through'),
			// The watermark and the last claim id given, in one row.
			extracted: rawMeta(db, 'extracted_through'),
			since: metaValue(db, 'recall_since'),
			version: metaValue(db, 'extractor_version')
		}).toEqual({
			interpreted: before.newest,
			extracted: `[${before.newest},0]`,
			since: before.newest,
			version: 1
		});
		expect(untouched(db)).toEqual(before.rest);
	});

	it('marks only the agent a hub in a home with no owner yet, and the owner once adopted', async () => {
		const { storage, db } = await productionHome();
		const store = new AgentStore(storage);
		store.wake();
		const hubs = () =>
			(
				db.prepare(`SELECT key FROM entity WHERE hub = 1 ORDER BY key`).all() as { key: string }[]
			).map((row) => row.key);
		expect(hubs()).toEqual(['agent:agent-1']);

		await store.adopt(
			{ organizationId: 'org-a', bornBy: 'user:sam', jurisdiction: null },
			new Date(9000)
		);
		expect(hubs()).toEqual(['agent:agent-1', 'user:sam']);
	});

	it('shows an item from before recall as the backlog, and hands none of them on', async () => {
		const { storage } = await productionHome();
		const store = new AgentStore(storage);
		store.wake();

		expect(store.item('m1')?.extraction).toEqual({ state: 'not_extracted', reason: 'backlog' });
		expect(store.item('m2')?.extraction).toEqual({ state: 'not_extracted', reason: 'self' });
		expect(store.item('e1')?.extraction).toEqual({ state: 'not_extracted', reason: 'content' });
		expect(store.uninterpreted()).toEqual([]);
	});

	it('starts a home born after it at 0, with nothing behind', async () => {
		const storage = memoryStorage();
		const store = new AgentStore(storage);
		store.migrate();
		expect(rawMeta(storage.db, 'extracted_through')).toBe('[0,0]');
		for (const key of ['interpreted_through', 'recall_since']) {
			expect([key, metaValue(storage.db, key)]).toEqual([key, 0]);
		}
	});

	it('keeps nothing when it fails partway, and the next wake runs it again', async () => {
		const { storage, db } = await productionHome();
		new AgentStore(storage).migrate(10);
		const before = tableRows(db, 'entity');
		const columns = () => db.prepare(`SELECT name FROM pragma_table_info('entity')`).all();
		const beforeColumns = columns();
		let fail = true;
		const flaky: AgentStorage = {
			sql: {
				exec(query, ...bindings) {
					if (fail && /CREATE TABLE claim/.test(query)) throw new Error('the object was reset');
					return storage.sql.exec(query, ...bindings);
				}
			},
			transactionSync: (closure) => storage.transactionSync(closure)
		};

		expect(() => new AgentStore(flaky).wake()).toThrow('the object was reset');
		expect(metaValue(db, 'schema_version')).toBe(10);
		expect(tableRows(db, 'entity')).toEqual(before);
		expect(columns()).toEqual(beforeColumns);
		expect(metaValue(db, 'recall_since')).toBeUndefined();

		fail = false;
		new AgentStore(flaky).wake();
		expect(metaValue(db, 'schema_version')).toBe(12);
		expect(tableRows(db, 'alias')).toEqual([]);
	});
});

// Home migration 12 (recall R2, decision 8): `action.cites` and `read_ptr.topics`, two nullable
// columns. No row is rewritten and no index added, so an action stored before it reads `cites: []`.

describe('home migration 12 (recall R2)', () => {
	it.each([
		['production, adopted (migration 5)', productionHome],
		['stage 6, with an action (migration 7)', stage6Home]
	])(
		'adds cites to action, meta to read_ptr, and label_by to entity, keeping every row: %s',
		async (_, home) => {
			const { storage, db } = await home();
			const store = new AgentStore(storage);
			store.migrate(11);
			const before = untouched(db);
			const indexes = db
				.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' ORDER BY name`)
				.all();

			store.migrate();

			expect(metaValue(db, 'schema_version')).toBe(12);
			const columnsOf = (table: string) =>
				(
					db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all() as { name: string }[]
				).map((column) => column.name);
			expect(columnsOf('action').at(-1)).toBe('cites');
			expect(columnsOf('read_ptr').at(-1)).toBe('meta');
			expect(columnsOf('entity').at(-1)).toBe('label_by');
			const after = untouched(db);
			expect({ ...after, action: undefined }).toEqual({ ...before, action: undefined });
			expect(after.action ?? []).toEqual(
				((before.action ?? []) as object[]).map((row) => ({ ...row, cites: null }))
			);
			expect(
				db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' ORDER BY name`).all()
			).toEqual(indexes);
			for (const row of (before.action ?? []) as { id: string }[]) {
				expect(store.actionContext(row.id)?.action.cites).toEqual([]);
			}
		}
	);
});
