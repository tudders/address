import type { LedgerScope } from '../../domain/agent';
import { capFor, dayOf } from '../../domain/budget';
import type { ModelProfile } from '../../domain/model';
import { isRefusalCode, type Refusal } from '../../domain/refusal';
import {
	defaultSettings,
	extension,
	route,
	type AgentKey,
	type KeyChoice,
	type StoredSettings,
	type ThinkingSettings
} from '../../domain/routing';
import type { DailyTotal, Outcome, UsageRecord } from '../../domain/usage';
import type { SettingsChange } from '../../ports/settings-store';
import type {
	ExtendRequest,
	Extension,
	LedgerMeter,
	Reservation,
	ReservationRequest,
	Settlement
} from '../../ports/usage-ledger';
import type { RollupReport } from './rollup-store';
import { countingWrites, dayMs, migrate, type SqlStorage, type SqlValue } from './sql';

// The SQL inside one agent's thinking ledger. `ThinkingLedger` (the Durable Object) is a thin RPC
// shell over this, so the same code runs and is tested against Node's SQLite.
//
// Why a Durable Object per agent and not D1: every model call writes a usage row and updates a
// running total, and the D1 directory is already the app's ceiling (10 GB, one write primary). One
// object per agent spreads those writes across as many objects as there are agents, and because an
// object is single-threaded, "check the budget and reserve" is atomic without locks. The agent's
// settings live here too, so a thought reads them without leaving the object.
//
// Each change to a day's totals marks that day for reporting to the organisation's rollup, which the
// Durable Object sends a moment later (`reports` / `reported`).

export const ledgerMigrations: readonly (readonly string[])[] = [
	[
		`CREATE TABLE settings (
			id INTEGER PRIMARY KEY CHECK (id = 1),
			body TEXT NOT NULL,
			version INTEGER NOT NULL,
			updated_at INTEGER NOT NULL,
			updated_by TEXT NOT NULL
		)`,
		// A worst-case cost held against the day's budget while a call is in flight.
		`CREATE TABLE reservation (
			id TEXT PRIMARY KEY,
			organization_id TEXT NOT NULL,
			day TEXT NOT NULL,
			agent TEXT NOT NULL,
			task TEXT NOT NULL,
			model TEXT NOT NULL,
			host TEXT NOT NULL,
			cause_id TEXT,
			estimate INTEGER NOT NULL,
			created_at INTEGER NOT NULL
		)`,
		`CREATE INDEX reservation_day_agent_idx ON reservation (day, agent)`,
		`CREATE INDEX reservation_created_at_idx ON reservation (created_at)`,
		// One row per attempt. An empty string stands for "no model" so the column can sit in a
		// primary key below.
		`CREATE TABLE usage (
			id TEXT PRIMARY KEY,
			organization_id TEXT NOT NULL,
			at INTEGER NOT NULL,
			day TEXT NOT NULL,
			agent TEXT NOT NULL,
			task TEXT NOT NULL,
			model TEXT NOT NULL,
			host TEXT NOT NULL,
			input_tokens INTEGER NOT NULL,
			output_tokens INTEGER NOT NULL,
			cached_input_tokens INTEGER NOT NULL,
			cache_write_tokens INTEGER NOT NULL,
			cost INTEGER NOT NULL,
			cost_source TEXT NOT NULL,
			latency_ms INTEGER NOT NULL,
			cause_id TEXT,
			outcome TEXT NOT NULL,
			refusal TEXT
		)`,
		`CREATE INDEX usage_at_id_idx ON usage (at, id)`,
		// Running totals, kept in the same transaction as each usage row. Budget checks and the usage
		// view read these, never the rows: a day has one total per model and task.
		`CREATE TABLE daily_total (
			day TEXT NOT NULL,
			agent TEXT NOT NULL,
			model TEXT NOT NULL,
			task TEXT NOT NULL,
			calls INTEGER NOT NULL,
			answered INTEGER NOT NULL,
			failed INTEGER NOT NULL,
			refused INTEGER NOT NULL,
			input_tokens INTEGER NOT NULL,
			output_tokens INTEGER NOT NULL,
			cached_input_tokens INTEGER NOT NULL,
			cost INTEGER NOT NULL,
			PRIMARY KEY (day, agent, model, task)
		)`
	],
	[
		// Whose ledger this is, fixed by its first call, and the counter that orders its reports.
		`CREATE TABLE owner (
			id INTEGER PRIMARY KEY CHECK (id = 1),
			organization_id TEXT NOT NULL,
			agent_id TEXT NOT NULL,
			handle TEXT NOT NULL,
			seq INTEGER NOT NULL
		)`,
		// Days whose totals changed since they were last reported to the organisation's rollup.
		`CREATE TABLE pending_report (
			day TEXT PRIMARY KEY,
			mark INTEGER NOT NULL
		)`
	],
	[
		// ADR 0007: an agent is its id, and its name is a label. Usage is keyed by id from here on.
		`ALTER TABLE owner RENAME COLUMN handle TO name`
	],
	[
		// Agents stage 5: each agent thinks on a key of its own, held here sealed, so a model call
		// reads nothing else. Null until its owner chooses one.
		`ALTER TABLE settings ADD COLUMN sealed_key TEXT`,
		// An agent holds a handful of live reservations at once. Scanning them costs less than
		// keeping two indexes on every reserve and settle (four row writes per model call).
		`DROP INDEX IF EXISTS reservation_day_agent_idx`,
		`DROP INDEX IF EXISTS reservation_created_at_idx`
	],
	[
		// Agents stage 9: the three tables written on every thought become `WITHOUT ROWID`, so a row
		// and its primary key are one entry, not two: a reservation writes 1 row instead of 2, a usage
		// record 2 instead of 3, and a newly pending day 1 instead of 2. No ledger table is a
		// foreign-key parent or child, so each is rebuilt in place (create, copy, drop, rename), in the
		// one transaction this migration runs in. `daily_total` stays a rowid table: its write per
		// thought is an in-place update either way, and stage 6's `prune` deletes it by `rowid`, so a
		// code rollback keeps working.
		`CREATE TABLE reservation_new (
			id TEXT PRIMARY KEY,
			organization_id TEXT NOT NULL,
			day TEXT NOT NULL,
			agent TEXT NOT NULL,
			task TEXT NOT NULL,
			model TEXT NOT NULL,
			host TEXT NOT NULL,
			cause_id TEXT,
			estimate INTEGER NOT NULL,
			created_at INTEGER NOT NULL
		) WITHOUT ROWID`,
		`INSERT INTO reservation_new SELECT id, organization_id, day, agent, task, model, host,
			cause_id, estimate, created_at FROM reservation`,
		`DROP TABLE reservation`,
		`ALTER TABLE reservation_new RENAME TO reservation`,
		`CREATE TABLE usage_new (
			id TEXT PRIMARY KEY,
			organization_id TEXT NOT NULL,
			at INTEGER NOT NULL,
			day TEXT NOT NULL,
			agent TEXT NOT NULL,
			task TEXT NOT NULL,
			model TEXT NOT NULL,
			host TEXT NOT NULL,
			input_tokens INTEGER NOT NULL,
			output_tokens INTEGER NOT NULL,
			cached_input_tokens INTEGER NOT NULL,
			cache_write_tokens INTEGER NOT NULL,
			cost INTEGER NOT NULL,
			cost_source TEXT NOT NULL,
			latency_ms INTEGER NOT NULL,
			cause_id TEXT,
			outcome TEXT NOT NULL,
			refusal TEXT
		) WITHOUT ROWID`,
		`INSERT INTO usage_new SELECT id, organization_id, at, day, agent, task, model, host,
			input_tokens, output_tokens, cached_input_tokens, cache_write_tokens, cost, cost_source,
			latency_ms, cause_id, outcome, refusal FROM usage`,
		// Drops `usage_at_id_idx` with it; the usage view's index is made again on the new table.
		`DROP TABLE usage`,
		`ALTER TABLE usage_new RENAME TO usage`,
		`CREATE INDEX usage_at_id_idx ON usage (at, id)`,
		`CREATE TABLE pending_report_new (
			day TEXT PRIMARY KEY,
			mark INTEGER NOT NULL
		) WITHOUT ROWID`,
		`INSERT INTO pending_report_new SELECT day, mark FROM pending_report`,
		`DROP TABLE pending_report`,
		`ALTER TABLE pending_report_new RENAME TO pending_report`
	],
	[
		// Recall R2 (decision 2): a thought with tools is several model calls on one reservation, settled
		// once, so a usage record says how many calls it covered. Every record before it is one. A
		// column with a default rewrites no row and adds no index, so no write moves.
		`ALTER TABLE usage ADD COLUMN calls INTEGER NOT NULL DEFAULT 1`
	]
];

/** The settings row's JSON body: the owner's choices, with the key's id and label (not its seal). */
interface SettingsBody extends ThinkingSettings {
	readonly key?: KeyChoice | null;
}

export const schemaVersion = ledgerMigrations.length;

/** A reservation not settled in this time stops counting against the budget. */
export const reservationTtlMs = 10 * 60_000;
/** Usage rows are kept this long; the daily totals much longer. */
export const usageRetentionDays = 35;
export const totalsRetentionDays = 400;
/** At most this many days are reported at once; the rest follow on the next report. */
export const reportBatch = 10;

/** The ledger was asked to act for an agent or organisation it does not belong to. */
export class LedgerOwnerError extends Error {
	constructor() {
		super('This ledger belongs to another agent.');
		this.name = 'LedgerOwnerError';
	}
}

type ReservationRow = {
	id: string;
	organization_id: string;
	day: string;
	agent: string;
	task: string;
	model: string;
	host: string;
	cause_id: string | null;
	estimate: number;
	created_at: number;
};

type UsageRow = {
	id: string;
	organization_id: string;
	at: number;
	day: string;
	agent: string;
	task: string;
	model: string;
	host: string;
	input_tokens: number;
	output_tokens: number;
	cached_input_tokens: number;
	cache_write_tokens: number;
	cost: number;
	cost_source: string;
	latency_ms: number;
	cause_id: string | null;
	outcome: string;
	refusal: string | null;
	calls: number;
};

type TotalRow = {
	day: string;
	agent: string;
	model: string;
	task: string;
	calls: number;
	answered: number;
	failed: number;
	refused: number;
	input_tokens: number;
	output_tokens: number;
	cached_input_tokens: number;
	cost: number;
};

type OwnerRow = { organization_id: string; agent_id: string; name: string; seq: number };

const usageColumns = `id, organization_id, at, day, agent, task, model, host, input_tokens,
	output_tokens, cached_input_tokens, cache_write_tokens, cost, cost_source, latency_ms, cause_id,
	outcome, refusal, calls`;

const totalColumns = `day, agent, model, task, calls, answered, failed, refused, input_tokens,
	output_tokens, cached_input_tokens, cost`;

function toUsage(row: UsageRow): UsageRecord {
	return {
		id: row.id,
		organizationId: row.organization_id,
		agent: row.agent,
		task: row.task,
		model: row.model || null,
		host: row.host || null,
		tokens: {
			inputTokens: row.input_tokens,
			outputTokens: row.output_tokens,
			cachedInputTokens: row.cached_input_tokens,
			cacheWriteTokens: row.cache_write_tokens
		},
		costMicroUsd: row.cost,
		costSource: row.cost_source as UsageRecord['costSource'],
		latencyMs: row.latency_ms,
		causeId: row.cause_id,
		outcome: row.outcome as Outcome,
		refusal: row.refusal && isRefusalCode(row.refusal) ? row.refusal : null,
		at: new Date(row.at),
		calls: row.calls
	};
}

function toTotal(row: TotalRow): DailyTotal {
	return {
		day: row.day,
		agent: row.agent,
		model: row.model || null,
		task: row.task,
		calls: row.calls,
		answered: row.answered,
		failed: row.failed,
		refused: row.refused,
		inputTokens: row.input_tokens,
		outputTokens: row.output_tokens,
		cachedInputTokens: row.cached_input_tokens,
		costMicroUsd: row.cost
	};
}

const daysAgo = (at: number, days: number) => dayOf(new Date(at - days * dayMs));

export class LedgerStore {
	private readonly storage: SqlStorage;
	/** Counts the rows each call writes, so `reserve` and `settle` can report them (stage 6). */
	private readonly writes: ReturnType<typeof countingWrites>;

	constructor(
		storage: SqlStorage,
		private readonly newId: () => string = () => crypto.randomUUID()
	) {
		this.writes = countingWrites(storage);
		this.storage = this.writes.storage;
	}

	/** Brings the schema up to date. Safe to run on every construction. */
	migrate(): void {
		migrate(this.storage, ledgerMigrations);
	}

	/**
	 * Whether this ledger was ever written to. Reads only the schema, so asking writes nothing: a
	 * ledger opened by a page and never used must store nothing (`scale.md` rule 11).
	 */
	isBorn(): boolean {
		return (
			this.storage.sql
				.exec<{ name: string }>(
					`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta' LIMIT 1`
				)
				.toArray().length > 0
		);
	}

	/** Brings a ledger that exists up to date and says whether it exists. Never creates one. */
	wake(): boolean {
		if (!this.isBorn()) return false;
		this.migrate();
		return true;
	}

	/** What an unwritten ledger answers for its settings: the defaults, with nothing stored. */
	static unbornSettings(): StoredSettings {
		return defaultSettings;
	}

	// --- ownership ----------------------------------------------------------------------------

	private owner(): OwnerRow | undefined {
		return this.storage.sql
			.exec<OwnerRow>('SELECT organization_id, agent_id, name, seq FROM owner WHERE id = 1')
			.toArray()[0];
	}

	/**
	 * A ledger belongs to one agent of one organisation, fixed by its first call. Callers check that
	 * the agent is the organisation's before calling; this is the second lock on the same door.
	 */
	private claim(scope: LedgerScope): void {
		const sql = this.storage.sql;
		const owner = this.owner();
		if (!owner) {
			sql.exec(
				'INSERT INTO owner (id, organization_id, agent_id, name, seq) VALUES (1, ?, ?, ?, 0)',
				scope.organizationId,
				scope.agent.id,
				scope.agent.name
			);
			return;
		}
		if (owner.organization_id !== scope.organizationId || owner.agent_id !== scope.agent.id) {
			throw new LedgerOwnerError();
		}
		if (owner.name !== scope.agent.name) {
			sql.exec('UPDATE owner SET name = ? WHERE id = 1', scope.agent.name);
		}
	}

	/** Marks a day's totals as changed, so the next report to the rollup carries them. */
	private touch(day: string): void {
		const sql = this.storage.sql;
		sql.exec('UPDATE owner SET seq = seq + 1 WHERE id = 1');
		sql.exec(
			`INSERT INTO pending_report (day, mark) VALUES (?, (SELECT seq FROM owner WHERE id = 1))
			 ON CONFLICT (day) DO UPDATE SET mark = excluded.mark`,
			day
		);
	}

	// --- settings -----------------------------------------------------------------------------

	private storedSettings(): StoredSettings {
		const row = this.storage.sql
			.exec<{
				body: string;
				version: number;
				updated_at: number;
				updated_by: string;
			}>('SELECT body, version, updated_at, updated_by FROM settings WHERE id = 1')
			.toArray()[0];
		if (!row) return defaultSettings;
		const body = JSON.parse(row.body) as SettingsBody;
		return {
			routes: body.routes,
			dailyBudgetMicroUsd: body.dailyBudgetMicroUsd,
			key: body.key ?? null,
			version: row.version,
			updatedAt: new Date(row.updated_at),
			updatedBy: row.updated_by
		};
	}

	settings(scope: LedgerScope): StoredSettings {
		return this.storage.transactionSync(() => {
			this.claim(scope);
			return this.storedSettings();
		});
	}

	/**
	 * The sealed key, for reading the key's model list from its provider (models stage 1). Never
	 * leaves through `settings()`, which the owner's pages read.
	 */
	key(scope: LedgerScope): AgentKey | null {
		return this.storage.transactionSync(() => {
			this.claim(scope);
			return this.sealedKey();
		});
	}

	/** The sealed key, or null when the agent has none. Never leaves through `settings()`. */
	private sealedKey(): AgentKey | null {
		const row = this.storage.sql
			.exec<{
				body: string;
				sealed_key: string | null;
			}>('SELECT body, sealed_key FROM settings WHERE id = 1')
			.toArray()[0];
		const choice = row ? ((JSON.parse(row.body) as SettingsBody).key ?? null) : null;
		return choice && row?.sealed_key ? { ...choice, sealed: row.sealed_key } : null;
	}

	saveSettings(scope: LedgerScope, change: SettingsChange): StoredSettings {
		return this.storage.transactionSync(() => {
			this.claim(scope);
			// An absent key keeps the one the agent has; null removes it.
			const key: AgentKey | null = change.key === undefined ? this.sealedKey() : change.key;
			const body: SettingsBody = {
				routes: change.settings.routes,
				dailyBudgetMicroUsd: change.settings.dailyBudgetMicroUsd,
				key: key ? { connectionId: key.connectionId, label: key.label } : null
			};
			this.writeSettings(body, key?.sealed ?? null, change.at.getTime(), change.actor);
			// The overview shows each agent's cap, so a new cap is reported like new spending.
			this.touch(dayOf(change.at));
			return this.storedSettings();
		});
	}

	private writeSettings(
		body: SettingsBody,
		sealed: string | null,
		at: number,
		actor: string
	): void {
		this.storage.sql.exec(
			`INSERT INTO settings (id, body, sealed_key, version, updated_at, updated_by)
			 VALUES (1, ?, ?, 1, ?, ?)
			 ON CONFLICT (id) DO UPDATE SET body = excluded.body, sealed_key = excluded.sealed_key,
			 version = settings.version + 1, updated_at = excluded.updated_at,
			 updated_by = excluded.updated_by`,
			JSON.stringify(body),
			sealed,
			at,
			actor
		);
	}

	/**
	 * A connection was reconnected (`key` is its new seal) or revoked (null). Changes this ledger
	 * only when its key is that connection, and raises the settings version so a thought already
	 * routed with the old key goes stale instead of using it.
	 */
	rekey(scope: LedgerScope, connectionId: string, key: AgentKey | null, at: Date): boolean {
		return this.storage.transactionSync(() => {
			this.claim(scope);
			const current = this.storedSettings();
			if (current.key?.connectionId !== connectionId) return false;
			const body: SettingsBody = {
				routes: current.routes,
				dailyBudgetMicroUsd: current.dailyBudgetMicroUsd,
				key: key ? { connectionId: key.connectionId, label: key.label } : null
			};
			this.writeSettings(body, key?.sealed ?? null, at.getTime(), 'platform:integrations');
			return true;
		});
	}

	// --- spending -----------------------------------------------------------------------------

	/**
	 * Settled cost plus live reservations for the day, but for `except` (a reservation being extended,
	 * whose hold is about to be replaced). Everything in this ledger is one agent's.
	 */
	private spent(day: string, at: number, except = ''): number {
		const sql = this.storage.sql;
		const sum = (query: string, ...bindings: SqlValue[]) =>
			sql.exec<{ total: number }>(query, ...bindings).toArray()[0]?.total ?? 0;
		return (
			sum('SELECT COALESCE(SUM(cost), 0) AS total FROM daily_total WHERE day = ?', day) +
			sum(
				`SELECT COALESCE(SUM(estimate), 0) AS total FROM reservation
				 WHERE day = ? AND created_at > ? AND id != ?`,
				day,
				at - reservationTtlMs,
				except
			)
		);
	}

	private record(row: UsageRow): void {
		const sql = this.storage.sql;
		sql.exec(
			`INSERT INTO usage (${usageColumns})
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			row.id,
			row.organization_id,
			row.at,
			row.day,
			row.agent,
			row.task,
			row.model,
			row.host,
			row.input_tokens,
			row.output_tokens,
			row.cached_input_tokens,
			row.cache_write_tokens,
			row.cost,
			row.cost_source,
			row.latency_ms,
			row.cause_id,
			row.outcome,
			row.refusal,
			row.calls
		);
		sql.exec(
			`INSERT INTO daily_total (${totalColumns})
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT (day, agent, model, task) DO UPDATE SET
				calls = calls + excluded.calls,
				answered = answered + excluded.answered,
				failed = failed + excluded.failed,
				refused = refused + excluded.refused,
				input_tokens = input_tokens + excluded.input_tokens,
				output_tokens = output_tokens + excluded.output_tokens,
				cached_input_tokens = cached_input_tokens + excluded.cached_input_tokens,
				cost = cost + excluded.cost`,
			row.day,
			row.agent,
			row.model,
			row.task,
			row.calls,
			row.outcome === 'answered' ? 1 : 0,
			row.outcome === 'failed' ? 1 : 0,
			row.outcome === 'refused' ? 1 : 0,
			row.input_tokens,
			row.output_tokens,
			row.cached_input_tokens,
			row.cost
		);
		this.touch(row.day);
	}

	/**
	 * Routes against the agent's spend today and, if a model fits, holds its worst-case cost. One
	 * transaction, and the object is single-threaded, so two calls can never both take the last of a
	 * budget. A refusal is recorded as usage at no cost. Answers with the rows it wrote.
	 */
	reserve(request: ReservationRequest): Reservation & { meter: LedgerMeter } {
		const { result, meter } = this.writes.measure(() => this.reserveOnce(request));
		return { ...result, meter };
	}

	private reserveOnce(request: ReservationRequest): Reservation {
		return this.storage.transactionSync((): Reservation => {
			this.claim(request);
			// The caller routed with the settings it read. If they changed since, a budget lowered or a
			// key revoked in between must still apply: grant nothing and let it read again.
			if (this.storedSettings().version !== request.settingsVersion) {
				return { ok: false, stale: true };
			}
			const key = this.sealedKey();
			const at = request.at.getTime();
			const day = dayOf(request.at);
			const decision = route({
				chain: request.chain,
				keyConnected: key !== null || request.rehearsal,
				spent: this.spent(day, at),
				cap: capFor(request.cap, request.budgetShare),
				inputTokens: request.inputTokens,
				maxOutputTokens: request.maxOutputTokens,
				webSearch: request.webSearch === true
			});

			if (!decision.ok) {
				this.refuse(request, decision.refusal, day, at);
				return { ok: false, refusal: decision.refusal };
			}

			const id = this.newId();
			this.storage.sql.exec(
				`INSERT INTO reservation (id, organization_id, day, agent, task, model, host, cause_id,
					estimate, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				id,
				request.organizationId,
				day,
				request.agent.id,
				request.task,
				decision.model.id,
				// The `host` column predates models stage 1; it holds the provider the model was listed by.
				decision.model.provider,
				request.causeId,
				decision.estimate,
				at
			);
			return {
				ok: true,
				id,
				model: decision.model,
				estimate: decision.estimate,
				fallbacks: decision.fallbacks,
				key
			};
		});
	}

	/**
	 * Holds one more model call on an open reservation (recall R2, decision 2): its estimate becomes
	 * what the calls so far cost plus the next call's worst case, if that, today's spend, and every
	 * other live hold fit under the cap (or the thought's share of it). One row: the reservation,
	 * whose expiry starts again so a long loop's hold keeps counting. A refusal changes nothing and is
	 * not recorded: the thought settles what it spent. Answers with the rows it wrote.
	 */
	extend(request: ExtendRequest): Extension & { meter: LedgerMeter } {
		const { result, meter } = this.writes.measure(() => this.extendOnce(request));
		return { ...result, meter };
	}

	private extendOnce(request: ExtendRequest): Extension {
		return this.storage.transactionSync((): Extension => {
			this.claim(request);
			const settings = this.storedSettings();
			if (settings.version !== request.settingsVersion) return { ok: false, stale: true };
			const held = this.storage.sql
				.exec<{ day: string }>('SELECT day FROM reservation WHERE id = ?', request.reservationId)
				.toArray()[0];
			if (!held) throw new Error(`No reservation ${request.reservationId} to extend.`);

			const at = request.at.getTime();
			const decision = extension({
				model: request.model,
				spent: this.spent(held.day, at, request.reservationId),
				spentSoFar: request.spentMicroUsd,
				// The version matches, so this is the cap the thought reserved against.
				cap: capFor(settings.dailyBudgetMicroUsd, request.budgetShare),
				inputTokens: request.inputTokens,
				maxOutputTokens: request.maxOutputTokens,
				webSearch: request.webSearch === true
			});
			if (!decision.ok) return { ok: false, refusal: decision.refusal };
			this.storage.sql.exec(
				'UPDATE reservation SET estimate = ?, created_at = ? WHERE id = ?',
				decision.estimate,
				at,
				request.reservationId
			);
			return { ok: true, estimate: decision.estimate };
		});
	}

	private refuse(request: ReservationRequest, refusal: Refusal, day: string, at: number): void {
		const first: ModelProfile | undefined = request.chain[0];
		this.record({
			id: this.newId(),
			organization_id: request.organizationId,
			at,
			day,
			agent: request.agent.id,
			task: request.task,
			// A budget refusal names the model that was wanted; one before any choice names none.
			model: refusal.code === 'no_model' || refusal.code === 'no_key' ? '' : (first?.id ?? ''),
			host: first?.provider ?? '',
			input_tokens: 0,
			output_tokens: 0,
			cached_input_tokens: 0,
			cache_write_tokens: 0,
			cost: 0,
			cost_source: 'none',
			latency_ms: 0,
			cause_id: request.causeId,
			outcome: 'refused',
			refusal: refusal.code,
			calls: 1
		});
	}

	/**
	 * Replaces a reservation with what the call cost. Idempotent: the usage record takes the
	 * reservation's id, so settling twice returns the first record and counts once. Answers with the
	 * rows it wrote.
	 */
	settle(scope: LedgerScope, settlement: Settlement): UsageRecord & { meter: LedgerMeter } {
		const { result, meter } = this.writes.measure(() => this.settleOnce(scope, settlement));
		return { ...result, meter };
	}

	private settleOnce(scope: LedgerScope, settlement: Settlement): UsageRecord {
		return this.storage.transactionSync(() => {
			this.claim(scope);
			const sql = this.storage.sql;
			const existing = sql
				.exec<UsageRow>(`SELECT ${usageColumns} FROM usage WHERE id = ?`, settlement.reservationId)
				.toArray()[0];
			if (existing) return toUsage(existing);

			const reservation = sql
				.exec<ReservationRow>(
					`SELECT id, organization_id, day, agent, task, model, host, cause_id, estimate, created_at
					 FROM reservation WHERE id = ?`,
					settlement.reservationId
				)
				.toArray()[0];
			if (!reservation) throw new Error(`No reservation ${settlement.reservationId} to settle.`);

			const row: UsageRow = {
				id: reservation.id,
				organization_id: reservation.organization_id,
				at: settlement.at.getTime(),
				// Charged to the day it was reserved against, so a call that straddles midnight is
				// counted once, where its budget check was made.
				day: reservation.day,
				agent: reservation.agent,
				task: reservation.task,
				model: reservation.model,
				host: reservation.host,
				input_tokens: settlement.tokens.inputTokens,
				output_tokens: settlement.tokens.outputTokens,
				cached_input_tokens: settlement.tokens.cachedInputTokens,
				cache_write_tokens: settlement.tokens.cacheWriteTokens,
				cost: Math.max(0, Math.round(settlement.costMicroUsd)),
				cost_source: settlement.costSource,
				latency_ms: Math.max(0, Math.round(settlement.latencyMs)),
				cause_id: reservation.cause_id,
				outcome: settlement.outcome,
				refusal: null,
				calls: Math.max(1, Math.round(settlement.calls ?? 1))
			};
			this.record(row);
			sql.exec('DELETE FROM reservation WHERE id = ?', reservation.id);
			this.prune(settlement.at.getTime());
			return toUsage(row);
		});
	}

	/** Small, bounded clean-up on each settlement, so no sweep over the whole ledger is ever needed. */
	private prune(at: number): void {
		const sql = this.storage.sql;
		// A reservation this old was abandoned (its Worker died); it already stopped counting.
		sql.exec(
			`DELETE FROM reservation WHERE id IN
			 (SELECT id FROM reservation WHERE created_at < ? ORDER BY created_at LIMIT 50)`,
			at - 6 * reservationTtlMs
		);
		sql.exec(
			`DELETE FROM usage WHERE id IN (SELECT id FROM usage WHERE at < ? ORDER BY at LIMIT 100)`,
			at - usageRetentionDays * dayMs
		);
		sql.exec(
			`DELETE FROM daily_total WHERE rowid IN
			 (SELECT rowid FROM daily_total WHERE day < ? ORDER BY day LIMIT 100)`,
			daysAgo(at, totalsRetentionDays)
		);
	}

	totals(scope: LedgerScope, fromDay: string, toDay: string): DailyTotal[] {
		return this.storage.transactionSync(() => {
			this.claim(scope);
			return this.storage.sql
				.exec<TotalRow>(
					`SELECT ${totalColumns} FROM daily_total WHERE day >= ? AND day <= ? ORDER BY day`,
					fromDay,
					toDay
				)
				.toArray()
				.map(toTotal);
		});
	}

	recent(scope: LedgerScope, limit: number): UsageRecord[] {
		return this.storage.transactionSync(() => {
			this.claim(scope);
			return this.storage.sql
				.exec<UsageRow>(
					`SELECT ${usageColumns} FROM usage ORDER BY at DESC, id DESC LIMIT ?`,
					Math.min(Math.max(limit, 1), 200)
				)
				.toArray()
				.map(toUsage);
		});
	}

	// --- reporting to the organisation's rollup -----------------------------------------------

	/** Whether any day is waiting to be reported. */
	hasPendingReports(): boolean {
		return (
			this.storage.sql.exec<{ day: string }>('SELECT day FROM pending_report LIMIT 1').toArray()
				.length > 0
		);
	}

	/**
	 * The reports waiting to be sent: each changed day's whole totals, with the agent's cap. Building
	 * one changes nothing; `reported` clears it once the rollup has taken it.
	 */
	reports(at: Date): RollupReport[] {
		const owner = this.owner();
		if (!owner) return [];
		const sql = this.storage.sql;
		const days = sql
			.exec<{ day: string }>(
				`SELECT day FROM pending_report ORDER BY day DESC LIMIT ?`,
				reportBatch
			)
			.toArray();
		const budget = this.storedSettings().dailyBudgetMicroUsd;
		return days.map(({ day }) => ({
			organizationId: owner.organization_id,
			agent: { id: owner.agent_id, name: owner.name },
			day,
			seq: owner.seq,
			dailyBudgetMicroUsd: budget,
			rows: sql
				.exec<TotalRow>(`SELECT ${totalColumns} FROM daily_total WHERE day = ?`, day)
				.toArray()
				.map(toTotal),
			at
		}));
	}

	/**
	 * Clears a day once the rollup has its report. A change made while the report was in flight
	 * marked the day again with a later sequence number, so it stays pending. Answers the rows it
	 * wrote, for the ledger's `report` meter (agents stage 9).
	 */
	reported(day: string, seq: number): number {
		return this.writes.measure(() =>
			this.storage.sql.exec('DELETE FROM pending_report WHERE day = ? AND mark <= ?', day, seq)
		).meter.rowsWritten;
	}
}
