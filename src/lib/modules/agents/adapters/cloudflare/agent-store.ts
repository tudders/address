import { decodeCursor, pageFrom, type Page } from '$lib/shared/keyset-cursor';
import { addressOf, type AgentProfile } from '../../domain/agent';
import { chainReceipt, type Receipt, type ReceiptDraft } from '../../domain/receipt';
import type { HomeAmendment, HomeBirth } from '../../ports/agent-homes';
import type { ListingProjection } from '../../ports/agent-directory';

// The SQL inside one agent's home. `AgentHome` (the Durable Object) is a thin RPC shell over this,
// so the same code runs and is tested against Node's SQLite.
//
// Schema changes are an ordered list of migrations, and the version is stored in the home itself.
// There can be millions of homes and no way to enumerate them, so nothing migrates them in bulk.
// Each home brings itself up to date when it next wakes, which costs a single read once it is
// current. Never edit a shipped migration. Add a new one at the end.

const migrations: readonly (readonly string[])[] = [
	// 1. Stage 1: the profile and the append-only receipt log. Written with IF NOT EXISTS because
	// homes born before versioning already have these tables.
	[
		`CREATE TABLE IF NOT EXISTS profile (
			agent_id TEXT PRIMARY KEY,
			handle TEXT NOT NULL,
			name TEXT NOT NULL,
			purpose TEXT NOT NULL,
			version INTEGER NOT NULL,
			born_at INTEGER NOT NULL,
			updated_at INTEGER NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS receipt (
			id TEXT PRIMARY KEY,
			actor TEXT NOT NULL,
			verb TEXT NOT NULL,
			target TEXT NOT NULL,
			target_version INTEGER NOT NULL,
			result TEXT NOT NULL,
			content_hash TEXT NOT NULL,
			occurred_at INTEGER NOT NULL,
			cause_id TEXT REFERENCES receipt(id),
			root_cause_id TEXT NOT NULL,
			depth INTEGER NOT NULL,
			witness TEXT NOT NULL,
			signature TEXT
		)`,
		`CREATE INDEX IF NOT EXISTS receipt_occurred_at_idx ON receipt (occurred_at)`
	],
	// 2. Discovery setting, an exact keyset index for the trail, and the outbox.
	[
		`ALTER TABLE profile ADD COLUMN discoverable INTEGER NOT NULL DEFAULT 1`,
		`DROP INDEX IF EXISTS receipt_occurred_at_idx`,
		`CREATE INDEX receipt_occurred_at_id_idx ON receipt (occurred_at, id)`,
		// Changes the directory still has to hear about. Written in the same transaction as the change
		// itself and deleted only once delivered, so delivery is at-least-once. Projections are
		// version-guarded, so delivering twice is harmless.
		`CREATE TABLE outbox (
			id TEXT PRIMARY KEY,
			kind TEXT NOT NULL,
			payload TEXT NOT NULL,
			created_at INTEGER NOT NULL
		)`
	]
];

export const schemaVersion = migrations.length;

type SqlValue = string | number | null;

/** The slice of Durable Object storage the store uses. Node's SQLite stands in for it in tests. */
export interface AgentStorage {
	readonly sql: {
		exec<T extends Record<string, SqlStorageValue>>(
			query: string,
			...bindings: SqlValue[]
		): { toArray(): T[] };
	};
	transactionSync<T>(closure: () => T): T;
}

type ProfileRow = {
	agent_id: string;
	handle: string;
	name: string;
	purpose: string;
	version: number;
	discoverable: number;
	born_at: number;
};

type ReceiptRow = {
	id: string;
	actor: string;
	verb: string;
	target: string;
	target_version: number;
	result: string;
	content_hash: string;
	occurred_at: number;
	cause_id: string | null;
	root_cause_id: string;
	depth: number;
	witness: string;
	signature: string | null;
};

type OutboxRow = { id: string; kind: string; payload: string };

export interface OutboxItem {
	readonly id: string;
	readonly projection: ListingProjection;
}

function toProfile(row: ProfileRow): AgentProfile {
	return {
		agentId: row.agent_id,
		handle: row.handle,
		address: addressOf(row.handle),
		name: row.name,
		purpose: row.purpose,
		version: row.version,
		discoverable: row.discoverable === 1,
		bornAt: new Date(row.born_at)
	};
}

function toReceipt(row: ReceiptRow): Receipt {
	return {
		id: row.id,
		actor: row.actor,
		verb: row.verb as Receipt['verb'],
		target: row.target,
		targetVersion: row.target_version,
		result: row.result as Receipt['result'],
		contentHash: row.content_hash,
		occurredAt: new Date(row.occurred_at),
		causeId: row.cause_id,
		rootCauseId: row.root_cause_id,
		depth: row.depth,
		witness: row.witness as Receipt['witness'],
		signature: row.signature
	};
}

async function sha256(value: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
	return `sha256:${[...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

/** The hashed content of a profile version: what the agent is, not when or by whom. */
function constitutionOf(
	profile: Pick<AgentProfile, 'handle' | 'name' | 'purpose'> & { discoverable?: boolean }
) {
	return JSON.stringify({
		handle: profile.handle,
		name: profile.name,
		purpose: profile.purpose,
		...(profile.discoverable === undefined ? {} : { discoverable: profile.discoverable })
	});
}

export class AgentStore {
	constructor(
		private readonly storage: AgentStorage,
		private readonly newId: () => string = () => crypto.randomUUID()
	) {}

	/** Brings the schema up to date. Safe to run on every construction. */
	migrate(): void {
		const sql = this.storage.sql;
		sql.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL)');
		const current =
			sql
				.exec<{ value: number }>(`SELECT value FROM meta WHERE key = 'schema_version'`)
				.toArray()[0]?.value ?? 0;

		for (let version = current + 1; version <= migrations.length; version++) {
			this.storage.transactionSync(() => {
				for (const statement of migrations[version - 1]) sql.exec(statement);
				sql.exec(
					`INSERT INTO meta (key, value) VALUES ('schema_version', ?)
					 ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
					version
				);
			});
		}
	}

	private profileRow(): ProfileRow | undefined {
		return this.storage.sql.exec<ProfileRow>('SELECT * FROM profile LIMIT 1').toArray()[0];
	}

	private insertReceipt(receipt: Receipt): void {
		this.storage.sql.exec(
			`INSERT INTO receipt (id, actor, verb, target, target_version, result, content_hash,
			 occurred_at, cause_id, root_cause_id, depth, witness, signature)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			receipt.id,
			receipt.actor,
			receipt.verb,
			receipt.target,
			receipt.targetVersion,
			receipt.result,
			receipt.contentHash,
			receipt.occurredAt.getTime(),
			receipt.causeId,
			receipt.rootCauseId,
			receipt.depth,
			receipt.witness,
			receipt.signature
		);
	}

	async birth(birth: HomeBirth): Promise<Receipt> {
		const sql = this.storage.sql;
		const existing = this.profileRow();
		if (existing) {
			if (existing.agent_id !== birth.agentId) {
				throw new Error('This home already belongs to another agent.');
			}
			// A retried birth: answer with the receipt already written, never a second one.
			const first = sql
				.exec<ReceiptRow>(
					`SELECT * FROM receipt WHERE verb = 'create' AND target = ? ORDER BY occurred_at LIMIT 1`,
					addressOf(birth.handle)
				)
				.toArray()[0];
			if (first) return toReceipt(first);
		}

		const draft: ReceiptDraft = {
			actor: birth.actor,
			verb: 'create',
			target: addressOf(birth.handle),
			targetVersion: 1,
			result: 'ok',
			contentHash: await sha256(constitutionOf(birth))
		};
		const receipt = chainReceipt(draft, {
			id: this.newId(),
			occurredAt: birth.bornAt,
			cause: null
		});

		// Both rows or neither: a home with a profile but no birth receipt would be an agent with no
		// account of how it came to exist.
		this.storage.transactionSync(() => {
			if (!existing) {
				sql.exec(
					`INSERT INTO profile (agent_id, handle, name, purpose, version, born_at, updated_at)
					 VALUES (?, ?, ?, ?, 1, ?, ?)`,
					birth.agentId,
					birth.handle,
					birth.name,
					birth.purpose,
					birth.bornAt.getTime(),
					birth.bornAt.getTime()
				);
			}
			this.insertReceipt(receipt);
		});

		return receipt;
	}

	profile(): AgentProfile | null {
		const row = this.profileRow();
		return row ? toProfile(row) : null;
	}

	/**
	 * Applies the change, bumps the version, writes the `update` receipt, and queues the directory
	 * projection, all in one transaction. Null when the home was never born.
	 */
	async amend(change: HomeAmendment): Promise<{ profile: AgentProfile; receipt: Receipt } | null> {
		const row = this.profileRow();
		if (!row) return null;

		const before = toProfile(row);
		const after: AgentProfile = {
			...before,
			name: change.amendment.name ?? before.name,
			purpose: change.amendment.purpose ?? before.purpose,
			discoverable: change.amendment.discoverable ?? before.discoverable,
			version: before.version + 1
		};
		const receipt = chainReceipt(
			{
				actor: change.actor,
				verb: 'update',
				target: after.address,
				targetVersion: after.version,
				result: 'ok',
				contentHash: await sha256(constitutionOf(after))
			},
			{ id: this.newId(), occurredAt: change.at, cause: null }
		);
		const projection: ListingProjection = {
			agentId: after.agentId,
			name: after.name,
			purpose: after.purpose,
			version: after.version
		};

		const sql = this.storage.sql;
		this.storage.transactionSync(() => {
			sql.exec(
				`UPDATE profile SET name = ?, purpose = ?, discoverable = ?, version = ?, updated_at = ?`,
				after.name,
				after.purpose,
				after.discoverable ? 1 : 0,
				after.version,
				change.at.getTime()
			);
			this.insertReceipt(receipt);
			sql.exec(
				`INSERT INTO outbox (id, kind, payload, created_at) VALUES (?, 'listing', ?, ?)`,
				this.newId(),
				JSON.stringify(projection),
				change.at.getTime()
			);
		});

		return { profile: after, receipt };
	}

	trail(cursor: string | null, limit: number): Page<Receipt> {
		const after = decodeCursor(cursor);
		const rows = after
			? this.storage.sql
					.exec<ReceiptRow>(
						`SELECT * FROM receipt WHERE occurred_at < ? OR (occurred_at = ? AND id < ?)
						 ORDER BY occurred_at DESC, id DESC LIMIT ?`,
						after.at.getTime(),
						after.at.getTime(),
						after.id,
						limit + 1
					)
					.toArray()
			: this.storage.sql
					.exec<ReceiptRow>(
						'SELECT * FROM receipt ORDER BY occurred_at DESC, id DESC LIMIT ?',
						limit + 1
					)
					.toArray();
		return pageFrom(rows.map(toReceipt), limit, (receipt) => ({
			at: receipt.occurredAt,
			id: receipt.id
		}));
	}

	/** Oldest first. A home has at most a handful pending, but the read is bounded all the same. */
	pending(limit = 50): OutboxItem[] {
		return this.storage.sql
			.exec<OutboxRow>(
				'SELECT id, kind, payload FROM outbox ORDER BY created_at, id LIMIT ?',
				limit
			)
			.toArray()
			.filter((row) => row.kind === 'listing')
			.map((row) => ({ id: row.id, projection: JSON.parse(row.payload) as ListingProjection }));
	}

	delivered(id: string): void {
		this.storage.sql.exec('DELETE FROM outbox WHERE id = ?', id);
	}
}
