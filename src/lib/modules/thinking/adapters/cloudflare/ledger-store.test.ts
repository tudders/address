import { beforeEach, describe, expect, it } from 'vitest';

import type { LedgerScope } from '../../domain/agent';
import type { ModelProfile } from '../../domain/model';
import type { ReservationRequest } from '../../ports/usage-ledger';
import { LedgerStore, ledgerMigrations, reservationTtlMs, schemaVersion } from './ledger-store';
import { memoryStorage } from './memory-storage';
import { dayMs, migrate } from './sql';

// The ThinkingLedger Durable Object is a thin RPC shell over LedgerStore: one per agent. These tests
// run the store's real SQL against Node's SQLite, with the same engine as the Workers runtime.

function model(id: string, input: number, output: number): ModelProfile {
	return {
		id,
		name: id,
		host: 'test',
		maker: 'test',
		contextWindow: 200_000,
		maxOutputTokens: 8_192,
		capabilities: [],
		pricing: { input, output, cachedInput: input / 10, cacheWrite: input }
	};
}

// $1 in / $5 out per Mtok: 2,000 prompt tokens + 1,000 answer tokens reserve 7,000 µ$.
const fast = model('maker/fast', 1_000_000, 5_000_000);
const cheap = model('maker/cheap', 100_000, 500_000);

const t0 = new Date('2026-12-09T10:00:00Z');
const at = (minutes: number) => new Date(t0.getTime() + minutes * 60_000);

const scope: LedgerScope = { organizationId: 'org-1', agent: { id: 'agent-1', name: 'Scout' } };

/** The ledger's current settings version, so a request is never stale unless a test makes it so. */
function versionNow(): number {
	try {
		return store.settings(scope).version;
	} catch {
		return 0;
	}
}

function request(overrides: Partial<ReservationRequest> = {}): ReservationRequest {
	return {
		...scope,
		task: 'reply',
		causeId: 'message-1',
		chain: [fast, cheap],
		// Routes as if keyed. These tests are about budgets; the key has its own below.
		rehearsal: true,
		settingsVersion: versionNow(),
		cap: 20_000,
		inputTokens: 2_000,
		maxOutputTokens: 1_000,
		at: t0,
		...overrides
	};
}

const answered = (reservationId: string, cost: number, when = at(1)) => ({
	reservationId,
	outcome: 'answered' as const,
	tokens: { inputTokens: 1_800, outputTokens: 300, cachedInputTokens: 600, cacheWriteTokens: 0 },
	costMicroUsd: cost,
	costSource: 'reported' as const,
	latencyMs: 850,
	at: when
});

let storage: ReturnType<typeof memoryStorage>;
let store: LedgerStore;
let ids: number;

beforeEach(() => {
	ids = 0;
	storage = memoryStorage();
	store = new LedgerStore(storage, () => `id-${String(++ids).padStart(4, '0')}`);
	store.migrate();
	store.migrate(); // idempotent, as on every Durable Object construction
});

describe('migrations', () => {
	it('records the schema version in the object itself', () => {
		expect(storage.db.prepare(`SELECT value FROM meta WHERE key = 'schema_version'`).get()).toEqual(
			{ value: schemaVersion }
		);
	});
});

describe('ownership', () => {
	it('belongs to the first agent and organisation that use it, and refuses any other', () => {
		store.settings(scope);
		expect(() => store.settings({ ...scope, organizationId: 'org-2' })).toThrow(/another agent/);
		expect(() => store.reserve(request({ agent: { id: 'agent-2', name: 'Scout' } }))).toThrow(
			/another agent/
		);
		expect(store.recent(scope, 10)).toEqual([]);
	});
});

describe('settings', () => {
	it('are the defaults, at version 0, until an owner saves', () => {
		expect(store.settings(scope)).toMatchObject({
			version: 0,
			routes: [],
			dailyBudgetMicroUsd: 1_000_000,
			updatedAt: null
		});
	});

	it('version on every save and remember who saved them', () => {
		const settings = {
			routes: [{ task: 'plan', models: ['maker/fast'] }],
			dailyBudgetMicroUsd: 5_000_000
		};
		store.saveSettings(scope, { settings, actor: 'user:alice', at: t0 });
		const saved = store.saveSettings(scope, {
			settings: { ...settings, dailyBudgetMicroUsd: 3_000_000 },
			actor: 'user:bob',
			at: at(1)
		});
		expect(saved).toEqual({
			...settings,
			dailyBudgetMicroUsd: 3_000_000,
			key: null,
			version: 2,
			updatedAt: at(1),
			updatedBy: 'user:bob'
		});
		expect(store.settings(scope)).toEqual(saved);
	});
});

describe("the agent's key", () => {
	const personal = { connectionId: 'conn-1', label: 'Personal', sealed: 'sealed-1' };
	const budget = { routes: [], dailyBudgetMicroUsd: 20_000 };

	it('is chosen with the settings, shown without its seal, and handed to a reservation', () => {
		const saved = store.saveSettings(scope, {
			settings: budget,
			key: personal,
			actor: 'user:alice',
			at: t0
		});
		expect(saved.key).toEqual({ connectionId: 'conn-1', label: 'Personal' });
		expect(JSON.stringify(store.settings(scope))).not.toContain('sealed-1');

		const reservation = store.reserve(request({ rehearsal: false }));
		expect(reservation).toMatchObject({ ok: true, key: personal });
	});

	it('is kept by a save that does not mention it, and removed by one that says null', () => {
		store.saveSettings(scope, { settings: budget, key: personal, actor: 'user:alice', at: t0 });
		store.saveSettings(scope, { settings: budget, actor: 'user:alice', at: at(1) });
		expect(store.settings(scope).key?.connectionId).toBe('conn-1');

		store.saveSettings(scope, { settings: budget, key: null, actor: 'user:alice', at: at(2) });
		expect(store.settings(scope).key).toBeNull();
		expect(store.reserve(request({ rehearsal: false }))).toMatchObject({
			ok: false,
			refusal: { code: 'no_key' }
		});
	});

	it('takes a reconnected seal, and drops a revoked one, only when it is that connection', () => {
		store.saveSettings(scope, { settings: budget, key: personal, actor: 'user:alice', at: t0 });
		const before = store.settings(scope).version;

		expect(store.rekey(scope, 'conn-other', null, at(1))).toBe(false);
		expect(store.settings(scope).version).toBe(before);

		const rotated = { ...personal, sealed: 'sealed-2' };
		expect(store.rekey(scope, 'conn-1', rotated, at(2))).toBe(true);
		expect(store.reserve(request({ rehearsal: false }))).toMatchObject({ key: rotated });

		expect(store.rekey(scope, 'conn-1', null, at(3))).toBe(true);
		expect(store.settings(scope)).toMatchObject({ key: null, updatedBy: 'platform:integrations' });
	});

	it('changes the settings version, so a thought routed with the old key goes stale', () => {
		store.saveSettings(scope, { settings: budget, key: personal, actor: 'user:alice', at: t0 });
		const routedAt = store.settings(scope).version;
		store.rekey(scope, 'conn-1', null, at(1));
		expect(store.reserve(request({ settingsVersion: routedAt, rehearsal: false }))).toEqual({
			ok: false,
			stale: true,
			meter: { rowsWritten: 0, databaseSize: expect.any(Number) }
		});
	});
});

describe('a reservation against settings that changed since they were read', () => {
	it('is stale: nothing is held, nothing recorded, and the budget saved since applies', () => {
		const readAt = store.settings(scope).version;
		store.saveSettings(scope, {
			settings: { routes: [], dailyBudgetMicroUsd: 0 },
			actor: 'user:alice',
			at: t0
		});

		expect(store.reserve(request({ settingsVersion: readAt, cap: 20_000 }))).toEqual({
			ok: false,
			stale: true,
			meter: { rowsWritten: 0, databaseSize: expect.any(Number) }
		});
		expect(store.recent(scope, 10)).toEqual([]);

		// Read again: the zero budget refuses.
		expect(store.reserve(request({ cap: 0 }))).toMatchObject({
			ok: false,
			refusal: { code: 'budget_used' }
		});
	});
});

describe('reserving', () => {
	it('holds the worst case until the call settles, then counts what it actually cost', () => {
		const first = store.reserve(request());
		expect(first).toMatchObject({ ok: true, id: 'id-0001', model: fast, estimate: 7_000 });

		// 7,000 held of 20,000: a second call fits, a third would not.
		expect(store.reserve(request()).ok).toBe(true);
		expect(store.reserve(request({ chain: [fast] }))).toMatchObject({
			ok: false,
			refusal: { code: 'budget_used' }
		});

		// Settling the first at its real cost (1,200) frees the difference.
		const usage = store.settle(scope, answered('id-0001', 1_200));
		expect(usage).toMatchObject({
			id: 'id-0001',
			agent: 'agent-1',
			model: 'maker/fast',
			costMicroUsd: 1_200,
			costSource: 'reported',
			outcome: 'answered',
			causeId: 'message-1'
		});
		expect(store.reserve(request({ chain: [fast] })).ok).toBe(true);
	});

	it('records a refusal as usage at no cost, with its reason', () => {
		store.reserve(request({ rehearsal: false }));
		const [refused] = store.recent(scope, 10);
		expect(refused).toMatchObject({
			outcome: 'refused',
			refusal: 'no_key',
			costMicroUsd: 0,
			model: null,
			agent: 'agent-1'
		});
		expect(store.totals(scope, '2026-12-09', '2026-12-09')).toEqual([
			expect.objectContaining({ calls: 1, refused: 1, costMicroUsd: 0 })
		]);
	});

	it('near its cap, falls back to a cheaper model before refusing', () => {
		const capped = request({ cap: 8_000 });
		expect(store.reserve(capped).ok).toBe(true);
		// The second 7,000 would take the agent past 8,000; the cheap model (700) still fits.
		expect(store.reserve(capped)).toMatchObject({ ok: true, model: cheap });
		expect(store.reserve({ ...capped, chain: [fast] })).toMatchObject({
			ok: false,
			refusal: { code: 'budget_used' }
		});
	});

	it('stops counting a reservation that was never settled once it expires', () => {
		const tight = request({ cap: 7_000, chain: [fast] });
		expect(store.reserve(tight).ok).toBe(true);
		expect(store.reserve(tight).ok).toBe(false);
		const later = new Date(t0.getTime() + reservationTtlMs + 1);
		expect(store.reserve({ ...tight, at: later }).ok).toBe(true);
	});

	it('starts each UTC day with the whole budget again', () => {
		const tight = request({ cap: 7_000, chain: [fast] });
		const reserved = store.reserve(tight);
		if (!reserved.ok) throw new Error('expected a reservation');
		store.settle(scope, answered(reserved.id, 7_000));
		expect(store.reserve(tight).ok).toBe(false);
		expect(store.reserve({ ...tight, at: new Date('2026-12-10T00:00:01Z') }).ok).toBe(true);
	});
});

describe('settling', () => {
	it('is idempotent: settling twice records and counts once', () => {
		const reserved = store.reserve(request());
		if (!reserved.ok) throw new Error('expected a reservation');
		const { meter: first, ...once } = store.settle(scope, answered(reserved.id, 1_200));
		const { meter: again, ...twice } = store.settle(scope, answered(reserved.id, 1_200));
		expect(twice).toEqual(once);
		expect(first.rowsWritten).toBeGreaterThan(0);
		expect(again.rowsWritten).toBe(0);
		expect(store.totals(scope, '2026-12-09', '2026-12-09')).toEqual([
			expect.objectContaining({ calls: 1, answered: 1, costMicroUsd: 1_200 })
		]);
	});

	it('reports the rows each call wrote and the ledger size, for the meters (stage 6)', () => {
		const reserved = store.reserve(request());
		if (!reserved.ok) throw new Error('expected a reservation');
		// The reservation row; the runtime adds its index writes, which Node does not count.
		expect(reserved.meter?.rowsWritten).toBe(1);
		const settled = store.settle(scope, answered(reserved.id, 1_200));
		// The usage row, the day's total, the rollup mark (owner seq and pending report), and the
		// reservation deleted.
		expect(settled.meter?.rowsWritten).toBe(5);
		expect(settled.meter?.databaseSize).toBeGreaterThan(0);

		const refused = store.reserve(request({ cap: 0 }));
		// A refusal is recorded: its usage row, the day's total, and the rollup mark.
		expect(refused).toMatchObject({ ok: false, meter: { rowsWritten: 4 } });
	});

	it('refuses to settle a reservation it never made', () => {
		expect(() => store.settle(scope, answered('nope', 1))).toThrow(/No reservation/);
	});

	it('keeps running totals per day, model, and task, with tokens', () => {
		for (const cost of [1_000, 2_000]) {
			const reserved = store.reserve(request());
			if (!reserved.ok) throw new Error('expected a reservation');
			store.settle(scope, answered(reserved.id, cost));
		}
		const failed = store.reserve(request({ task: 'plan' }));
		if (!failed.ok) throw new Error('expected a reservation');
		store.settle(scope, {
			...answered(failed.id, 0),
			outcome: 'failed',
			tokens: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, cacheWriteTokens: 0 },
			costSource: 'none'
		});

		expect(store.totals(scope, '2026-12-01', '2026-12-31')).toEqual(
			expect.arrayContaining([
				{
					day: '2026-12-09',
					agent: 'agent-1',
					model: 'maker/fast',
					task: 'reply',
					calls: 2,
					answered: 2,
					failed: 0,
					refused: 0,
					inputTokens: 3_600,
					outputTokens: 600,
					cachedInputTokens: 1_200,
					costMicroUsd: 3_000
				},
				expect.objectContaining({ task: 'plan', calls: 1, failed: 1, costMicroUsd: 0 })
			])
		);
	});

	it('lists recent usage newest first', () => {
		for (const minute of [1, 2, 3]) {
			const reserved = store.reserve(request({ at: at(minute) }));
			if (!reserved.ok) throw new Error('expected a reservation');
			store.settle(scope, answered(reserved.id, 100, at(minute)));
		}
		expect(store.recent(scope, 2).map((usage) => usage.at)).toEqual([at(3), at(2)]);
	});
});

describe('reporting to the rollup', () => {
	it('reports each changed day whole, with the cap, until the rollup has it', () => {
		expect(store.reports(t0)).toEqual([]);
		const reserved = store.reserve(request());
		if (!reserved.ok) throw new Error('expected a reservation');
		// A reservation alone changes no totals.
		expect(store.hasPendingReports()).toBe(false);
		store.settle(scope, answered(reserved.id, 1_200));

		const [report] = store.reports(at(2));
		expect(report).toMatchObject({
			organizationId: 'org-1',
			agent: { id: 'agent-1', name: 'Scout' },
			day: '2026-12-09',
			dailyBudgetMicroUsd: 1_000_000,
			rows: [expect.objectContaining({ calls: 1, costMicroUsd: 1_200 })]
		});
		store.reported(report.day, report.seq);
		expect(store.hasPendingReports()).toBe(false);
	});

	it('keeps a day pending when it changed again while its report was in flight', () => {
		store.reserve(request({ rehearsal: false }));
		const [inFlight] = store.reports(at(1));
		store.reserve(request({ rehearsal: false }));
		store.reported(inFlight.day, inFlight.seq);

		const [next] = store.reports(at(2));
		expect(next.seq).toBeGreaterThan(inFlight.seq);
		expect(next.rows).toEqual([expect.objectContaining({ calls: 2, refused: 2 })]);
	});

	it('reports a new budget, so the overview shows the cap the agent has now', () => {
		store.saveSettings(scope, {
			settings: { routes: [], dailyBudgetMicroUsd: 2_500_000 },
			actor: 'user:alice',
			at: t0
		});
		expect(store.reports(t0)).toEqual([
			expect.objectContaining({ day: '2026-12-09', dailyBudgetMicroUsd: 2_500_000, rows: [] })
		]);
	});
});

describe('a ledger that was never written to', () => {
	it('stores nothing when woken, and creates its schema only on the first write', () => {
		const empty = memoryStorage();
		const ledger = new LedgerStore(empty);
		const tables = () =>
			empty.db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all();

		expect(ledger.wake()).toBe(false);
		expect(tables()).toEqual([]);
		expect(LedgerStore.unbornSettings().version).toBe(0);

		ledger.migrate();
		expect(new LedgerStore(empty).wake()).toBe(true);
	});
});

// --- migration 5: the tables written per thought become `WITHOUT ROWID` (agents stage 9) ---------

/** A ledger built by the shipped migrations up to `version`, with the rows a working agent has. */
function ledgerAt(version: 3 | 4) {
	const old = memoryStorage();
	migrate(old, ledgerMigrations.slice(0, version));
	const run = (query: string, ...bindings: (string | number | null)[]) =>
		old.db.prepare(query).run(...bindings);
	const body = JSON.stringify({
		routes: [],
		dailyBudgetMicroUsd: 18_000,
		...(version >= 4 ? { key: { connectionId: 'conn-1', label: 'Personal' } } : {})
	});
	if (version >= 4) {
		run(
			`INSERT INTO settings (id, body, sealed_key, version, updated_at, updated_by)
			 VALUES (1, ?, 'sealed-1', 3, ?, 'user:alice')`,
			body,
			t0.getTime()
		);
	} else {
		run(
			`INSERT INTO settings (id, body, version, updated_at, updated_by)
			 VALUES (1, ?, 3, ?, 'user:alice')`,
			body,
			t0.getTime()
		);
	}
	run(
		`INSERT INTO owner (id, organization_id, agent_id, name, seq) VALUES (1, 'org-1', 'agent-1', 'Scout', 70)`
	);
	// 35 days of usage, two calls a day, each day with its running total.
	for (let days = 0; days < 35; days++) {
		const when = t0.getTime() - days * dayMs - 3_600_000;
		const day = new Date(when).toISOString().slice(0, 10);
		for (const call of [0, 1]) {
			run(
				`INSERT INTO usage VALUES (?, 'org-1', ?, ?, 'agent-1', 'reply', 'maker/fast', 'test',
				 1800, 300, 600, 0, 2500, 'reported', 850, ?, 'answered', NULL)`,
				`usage-${days}-${call}`,
				when + call,
				day,
				`message-${days}-${call}`
			);
		}
		run(
			`INSERT INTO daily_total VALUES (?, 'agent-1', 'maker/fast', 'reply', 2, 2, 0, 0, 3600,
			 600, 1200, 5000)`,
			day
		);
	}
	// A live reservation (a call in flight) and one abandoned an hour ago.
	run(
		`INSERT INTO reservation VALUES ('live-1', 'org-1', '2026-12-09', 'agent-1', 'reply',
		 'maker/fast', 'test', 'message-live', 7000, ?)`,
		t0.getTime() - 60_000
	);
	run(
		`INSERT INTO reservation VALUES ('dead-1', 'org-1', '2026-12-09', 'agent-1', 'reply',
		 'maker/fast', 'test', NULL, 7000, ?)`,
		t0.getTime() - 3_600_000
	);
	run(`INSERT INTO pending_report VALUES ('2026-12-08', 69)`);
	run(`INSERT INTO pending_report VALUES ('2026-12-09', 70)`);
	return old;
}

/** Every row of every ledger table, in key order, to compare before and after. */
function rows(db: ReturnType<typeof memoryStorage>['db']) {
	const all = (query: string) => db.prepare(query).all();
	return {
		settings: all('SELECT * FROM settings'),
		owner: all('SELECT * FROM owner'),
		reservation: all('SELECT * FROM reservation ORDER BY id'),
		usage: all('SELECT * FROM usage ORDER BY id'),
		dailyTotal: all('SELECT * FROM daily_total ORDER BY day, agent, model, task'),
		pendingReport: all('SELECT * FROM pending_report ORDER BY day')
	};
}

const withoutRowid = (db: ReturnType<typeof memoryStorage>['db'], table: string) =>
	/WITHOUT ROWID\s*$/i.test(
		(db.prepare(`SELECT sql FROM sqlite_master WHERE name = ?`).get(table) as { sql: string }).sql
	);

describe.each([3, 4] as const)('a ledger at migration %i, woken by stage 9', (version) => {
	it('keeps every row, and rebuilds the tables written per thought without a rowid', () => {
		const old = ledgerAt(version);
		const before = rows(old.db);
		expect(before.usage).toHaveLength(70);

		expect(new LedgerStore(old).wake()).toBe(true);

		const after = rows(old.db);
		expect(after).toEqual({
			...before,
			// Migration 4 added the seal column; a ledger from 3 has none to keep.
			settings: version === 3 ? [{ ...before.settings[0], sealed_key: null }] : before.settings
		});
		expect(old.db.prepare(`SELECT value FROM meta WHERE key = 'schema_version'`).get()).toEqual({
			value: schemaVersion
		});
		for (const table of ['reservation', 'usage', 'pending_report']) {
			expect(withoutRowid(old.db, table)).toBe(true);
		}
		// `daily_total` keeps its rowid, which stage 6's `prune` deletes by.
		expect(withoutRowid(old.db, 'daily_total')).toBe(false);
		expect(
			old.db
				.prepare(
					`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'usage' AND sql IS NOT NULL`
				)
				.all()
		).toEqual([{ name: 'usage_at_id_idx' }]);
		expect(
			old.db
				.prepare(
					`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'reservation' AND sql IS NOT NULL`
				)
				.all()
		).toEqual([]);
	});

	it('gives the same budget answers, settles its live reservation once, and lists usage as before', () => {
		const old = ledgerAt(version);
		const ledger = new LedgerStore(old, () => 'id-new');
		ledger.wake();

		// Today: 5,000 settled and 7,000 live of an 18,000 cap. The fast model's 7,000 no longer
		// fits, so it falls back; at 12,500 nothing fits. The hour-old reservation counts for nothing.
		const ask = (cap: number) =>
			ledger.reserve({ ...request({ settingsVersion: 3, cap }), rehearsal: version === 3 });
		expect(ask(12_500)).toMatchObject({ ok: false, refusal: { code: 'budget_used' } });
		expect(ask(18_000)).toMatchObject({ ok: true, model: { id: 'maker/cheap' } });

		const first = ledger.settle(scope, answered('live-1', 6_000));
		const second = ledger.settle(scope, answered('live-1', 6_000));
		expect(second).toEqual({
			...first,
			meter: { rowsWritten: 0, databaseSize: expect.any(Number) }
		});
		expect(ledger.totals(scope, '2026-12-09', '2026-12-09')).toEqual([
			// Two calls migrated, the refusal (it names the model it wanted), and the settled one.
			expect.objectContaining({ model: 'maker/fast', calls: 4, refused: 1, costMicroUsd: 11_000 })
		]);
		expect(ledger.recent(scope, 3).map((usage) => usage.id)).toEqual([
			'live-1',
			'id-new',
			'usage-0-1'
		]);
		expect(ledger.reports(at(2)).map((report) => report.day)).toEqual(['2026-12-09', '2026-12-08']);
	});

	it('keeps the settings version check, and the sealed key and its rekeying', () => {
		const old = ledgerAt(version);
		const ledger = new LedgerStore(old);
		ledger.wake();

		// A zero budget saved after the consumer read the settings: stale, nothing held or recorded.
		ledger.saveSettings(scope, {
			settings: { routes: [], dailyBudgetMicroUsd: 0 },
			actor: 'user:alice',
			at: t0
		});
		expect(ledger.reserve(request({ settingsVersion: 3, cap: 20_000 }))).toMatchObject({
			ok: false,
			stale: true
		});
		expect(ledger.reserve(request({ settingsVersion: 4, cap: 0 }))).toMatchObject({
			ok: false,
			refusal: { code: 'budget_used' }
		});

		if (version === 3) {
			expect(ledger.settings(scope).key).toBeNull();
			return;
		}
		const personal = { connectionId: 'conn-1', label: 'Personal', sealed: 'sealed-1' };
		expect(
			ledger.reserve(request({ settingsVersion: 4, cap: 20_000, rehearsal: false }))
		).toMatchObject({ ok: true, key: personal });
		const rotated = { ...personal, sealed: 'sealed-2' };
		expect(ledger.rekey(scope, 'conn-1', rotated, at(1))).toBe(true);
		expect(
			ledger.reserve(request({ settingsVersion: 5, cap: 40_000, rehearsal: false }))
		).toMatchObject({ ok: true, key: rotated });
	});
});

describe('migration 5', () => {
	it('is all or nothing: a copy that fails leaves the ledger at migration 4, with every row', () => {
		const old = ledgerAt(4);
		// A rowid table takes a NULL text key, which a `WITHOUT ROWID` one refuses. The code never
		// writes one; this forces the copy to fail partway, after the reservations were rebuilt.
		old.db
			.prepare(
				`INSERT INTO usage (id, organization_id, at, day, agent, task, model, host,
				input_tokens, output_tokens, cached_input_tokens, cache_write_tokens, cost, cost_source,
				latency_ms, cause_id, outcome, refusal)
				VALUES (NULL, 'org-1', 1, '2026-12-09', 'agent-1', 'reply', '', '', 0, 0, 0, 0, 0,
				'none', 0, NULL, 'failed', NULL)`
			)
			.run();
		const before = rows(old.db);

		expect(() => new LedgerStore(old).wake()).toThrow(/NOT NULL/);
		expect(old.db.prepare(`SELECT value FROM meta WHERE key = 'schema_version'`).get()).toEqual({
			value: 4
		});
		expect(rows(old.db)).toEqual(before);
		expect(withoutRowid(old.db, 'reservation')).toBe(false);
		expect(old.db.prepare(`SELECT name FROM sqlite_master WHERE name LIKE '%_new'`).all()).toEqual(
			[]
		);
	});

	it('runs on a new ledger too, which is born with the tables without a rowid', () => {
		for (const table of ['reservation', 'usage', 'pending_report']) {
			expect(withoutRowid(storage.db, table)).toBe(true);
		}
	});
});
