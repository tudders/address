import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';

import { decodeCursor } from '$lib/shared/keyset-cursor';
import { AgentStore, schemaVersion, type AgentStorage } from './agent-store';

// The AgentHome Durable Object is a thin RPC shell over AgentStore. These tests run the store's real
// SQL against Node's SQLite, standing in for Durable Object storage's `sql.exec` and
// `transactionSync`, with the same engine as the Workers runtime.

function memoryStorage(db = new DatabaseSync(':memory:')): AgentStorage & { db: DatabaseSync } {
	return {
		db,
		sql: {
			exec<T>(query: string, ...bindings: (string | number | null)[]) {
				const statement = db.prepare(query);
				const rows = (
					statement.columns().length > 0
						? statement.all(...bindings)
						: (statement.run(...bindings), [])
				) as T[];
				return { toArray: () => rows };
			}
		} as AgentStorage['sql'],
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

const t0 = new Date('2026-12-09T10:00:00Z');
const at = (minutes: number) => new Date(t0.getTime() + minutes * 60_000);

const birth = {
	agentId: 'agent-1',
	handle: 'scout',
	name: 'Scout',
	purpose: 'Find forums',
	actor: 'user:alice',
	bornAt: t0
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

		expect(upgraded.profile()).toMatchObject({ handle: 'old', version: 1, discoverable: true });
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
			target: 'agent:scout',
			targetVersion: 2,
			depth: 0
		});
		expect(store.profile()).toEqual(amended?.profile);
		expect(store.pending()).toEqual([
			{
				id: expect.any(String),
				projection: { agentId: 'agent-1', name: 'Scout', purpose: 'Find allotments', version: 2 }
			}
		]);
	});

	it('forgets an outbox item only once it is delivered', async () => {
		await store.amend({ amendment: { name: 'A' }, actor: 'user:bob', at: at(1) });
		await store.amend({ amendment: { name: 'B' }, actor: 'user:bob', at: at(2) });

		const [first, second] = store.pending();
		expect([first.projection.version, second.projection.version]).toEqual([2, 3]);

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
		expect(all).toHaveLength(7); // birth + 6 amendments
		expect(seen).toEqual(all);
		expect(pages).toBe(4);
		expect(store.trail(null, 100).items.at(-1)?.verb).toBe('create');
	});

	it('ends with a null cursor', () => {
		const page = store.trail(null, 10);
		expect(page.items).toHaveLength(1);
		expect(page.next).toBeNull();
	});

	it('treats a tampered cursor as the first page', () => {
		expect(decodeCursor('garbage')).toBeNull();
		expect(store.trail('garbage', 10).items).toHaveLength(1);
	});
});
