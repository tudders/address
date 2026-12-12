import { decodeCursor, pageFrom, type Page } from '$lib/shared/keyset-cursor';
import {
	addressOf,
	type AgentProfile,
	type HomeOwner,
	type Jurisdiction
} from '../../domain/agent';
import { monotonicIds } from '../../domain/ids';
import { addressTarget, type IssuedAddress, type MailPolicy } from '../../domain/mail-address';
import {
	chatLocale,
	ftsQueryOf,
	inboxRules,
	inboxTarget,
	itemKey,
	type EdgeDraft,
	type InboxEntry,
	type InboxQuery,
	type Item,
	type ItemDraft,
	type Trust
} from '../../domain/item';
import {
	isSettled,
	messageTarget,
	type Message,
	type MessageStatus,
	type TurnOutcome
} from '../../domain/message';
import { chainReceipt, type Receipt, type ReceiptDraft } from '../../domain/receipt';
import type {
	AddressIssue,
	Arrived,
	HomeAmendment,
	HomeArrival,
	HomeBirth,
	HomePost,
	HookSecret,
	ItemView,
	Posted
} from '../../ports/agent-homes';
import type { ListingProjection } from '../../ports/agent-directory';
import type { Turn } from '../../ports/turns';
import {
	decodeArrival,
	decodeSeq,
	encodeArrival,
	entryColumns,
	inboxMigration,
	itemColumns,
	snippetClose,
	snippetOpen,
	toEdge,
	toEntity,
	toEntry,
	toItem,
	toMessage,
	type EdgeRow,
	type EntityRow,
	type EntryRow,
	type ItemRow
} from './inbox-schema';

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
	],
	// 3. The conversation between the owner and the agent (chat, build step 3).
	[
		// `seq` is the message's place in the home's change feed. It is taken from one counter on every
		// insert *and* every status change, so a reader catching up with `seq > cursor` sees a message
		// again when its status moves on. Unique, so the feed read is one index range.
		// `(author, client_id)` is the retry key: one sender's clientId names one message, for ever.
		// Agent replies have no client id; SQLite treats NULLs as distinct, so they never collide.
		`CREATE TABLE message (
			id TEXT PRIMARY KEY,
			seq INTEGER NOT NULL UNIQUE,
			author TEXT NOT NULL,
			client_id TEXT,
			body TEXT NOT NULL,
			content_hash TEXT NOT NULL,
			created_at INTEGER NOT NULL,
			cause_id TEXT REFERENCES message (id),
			status TEXT NOT NULL,
			reason TEXT,
			receipt_id TEXT NOT NULL REFERENCES receipt (id)
		)`
	],
	// 4. The unified inbox (stage 3): every channel's items in one table, moved from `message`, with
	// entities, structural edges, full-text search, and the webhook secret. See `inbox-schema.ts`.
	inboxMigration,
	// 5. Identity is the id, and mail addresses are issued by the agent (ADR 0007). The handle goes:
	// every address in the home is built from `agent_id`. `mail_address` holds each address the agent
	// has given out, to whom, on what terms, and whether it has been taken back.
	[
		`ALTER TABLE profile DROP COLUMN handle`,
		`CREATE TABLE mail_address (
			id TEXT PRIMARY KEY,
			local_part TEXT NOT NULL UNIQUE,
			given_to TEXT NOT NULL,
			label TEXT,
			accept TEXT NOT NULL,
			sender TEXT,
			until INTEGER,
			issued_at INTEGER NOT NULL,
			revoked_at INTEGER,
			receipt_id TEXT NOT NULL REFERENCES receipt (id)
		)`,
		`CREATE INDEX mail_address_issued_at_id_idx ON mail_address (issued_at, id)`
	],
	// 6. The home owns itself (stage 4): which organisation it belongs to, who birthed it, and the
	// jurisdiction it was created in. Null in a home born before this stage until it is adopted.
	[
		`ALTER TABLE profile ADD COLUMN organization_id TEXT`,
		`ALTER TABLE profile ADD COLUMN born_by TEXT`,
		`ALTER TABLE profile ADD COLUMN jurisdiction TEXT`
	]
];

/** Who records the owner of a home born before stage 4, from the directory's listing. */
export const adoptionActor = 'platform:directory';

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
	name: string;
	purpose: string;
	version: number;
	discoverable: number;
	born_at: number;
	organization_id: string | null;
	born_by: string | null;
	jurisdiction: string | null;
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

const receiptColumns = `id, actor, verb, target, target_version, result, content_hash, occurred_at,
	cause_id, root_cause_id, depth, witness, signature`;

/** The secret's row name, and the receipt target that records each rotation. */
const hookSecretName = 'hook';

/**
 * What the home still has to hand on: a profile change the directory has not heard about, or a
 * stored message that has not yet been given to `Turns`.
 */
export type OutboxItem =
	| { readonly id: string; readonly kind: 'listing'; readonly projection: ListingProjection }
	| { readonly id: string; readonly kind: 'turn'; readonly messageId: string };

/** The owner's message after settling, and the agent's reply if the outcome was an answer. */
export interface Settled {
	readonly message: Message;
	readonly reply: Message | null;
}

/** What goes into the item table on top of the draft: who made the row, where, and when. */
interface ItemInsert {
	readonly id: string;
	readonly draft: ItemDraft;
	readonly externalId: string | null;
	readonly receivedAt: number;
	readonly causeId: string | null;
	readonly seq: number | null;
	readonly status: string | null;
	readonly receiptId: string;
}

function toProfile(row: ProfileRow): AgentProfile {
	return {
		agentId: row.agent_id,
		address: addressOf(row.agent_id),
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

type AddressRow = {
	id: string;
	local_part: string;
	given_to: string;
	label: string | null;
	accept: string;
	sender: string | null;
	until: number | null;
	issued_at: number;
	revoked_at: number | null;
	receipt_id: string;
};

function toAddress(row: AddressRow): IssuedAddress {
	const policy: MailPolicy =
		row.accept === 'sender' && row.sender
			? { accept: 'sender', sender: row.sender }
			: { accept: 'anyone' };
	return {
		id: row.id,
		localPart: row.local_part,
		givenTo: row.given_to,
		label: row.label,
		policy,
		until: row.until === null ? null : new Date(row.until),
		issuedAt: new Date(row.issued_at),
		revokedAt: row.revoked_at === null ? null : new Date(row.revoked_at)
	};
}

/** The hashed content of an issued address: what was given, to whom, on what terms. */
function grantOf(issue: AddressIssue): string {
	return JSON.stringify({
		localPart: issue.localPart,
		givenTo: issue.givenTo,
		policy: issue.policy,
		until: issue.until?.toISOString() ?? null
	});
}

async function sha256(value: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
	return `sha256:${[...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

function randomSecret(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(32));
	return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** The hashed content of an ownership record. */
function ownershipOf(owner: HomeOwner): string {
	return JSON.stringify({
		organizationId: owner.organizationId,
		bornBy: owner.bornBy,
		jurisdiction: owner.jurisdiction
	});
}

/** The hashed content of a profile version: what the agent is, not when or by whom. */
function constitutionOf(
	profile: Pick<AgentProfile, 'name' | 'purpose'> & { discoverable?: boolean }
) {
	return JSON.stringify({
		name: profile.name,
		purpose: profile.purpose,
		...(profile.discoverable === undefined ? {} : { discoverable: profile.discoverable })
	});
}

/** A chat item's draft: the conversation is one locale, and a chat message has no subject or files. */
function chatDraft(author: string, trust: Trust, body: string, contentHash: string): ItemDraft {
	return {
		channel: 'chat',
		locale: chatLocale,
		author,
		trust,
		subject: null,
		body,
		contentHash,
		externalId: null,
		attachments: [],
		meta: null,
		edges: []
	};
}

export class AgentStore {
	constructor(
		private readonly storage: AgentStorage,
		// Time-ordered and monotonic, so receipts written in the same millisecond still read in order.
		private readonly newId: () => string = monotonicIds()
	) {}

	/**
	 * Brings the schema up to date. Safe to run on every construction. `through` stops early, so a
	 * test can build a home as an older release left it.
	 */
	migrate(through = migrations.length): void {
		const sql = this.storage.sql;
		sql.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL)');
		const current = this.metaValue('schema_version');

		for (let version = current + 1; version <= through; version++) {
			this.storage.transactionSync(() => {
				for (const statement of migrations[version - 1]) sql.exec(statement);
				this.setMeta('schema_version', version);
			});
		}
	}

	private metaValue(key: string): number {
		return (
			this.storage.sql
				.exec<{ value: number }>(`SELECT value FROM meta WHERE key = ?`, key)
				.toArray()[0]?.value ?? 0
		);
	}

	private setMeta(key: string, value: number): void {
		this.storage.sql.exec(
			`INSERT INTO meta (key, value) VALUES (?, ?)
			 ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
			key,
			value
		);
	}

	/**
	 * Whether this home was ever born. Reads only the schema, so asking writes nothing: a name that
	 * was never born must store nothing (`scale.md` rule 11). A home from before schema versioning
	 * has a profile table and no meta table, so either counts.
	 */
	isBorn(): boolean {
		return (
			this.storage.sql
				.exec<{ name: string }>(
					`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('meta', 'profile') LIMIT 1`
				)
				.toArray().length > 0
		);
	}

	/**
	 * Brings a born home up to date and says whether it was born. An unborn home is left untouched,
	 * so every read on it answers from nothing, at no write cost.
	 */
	wake(): boolean {
		if (!this.isBorn()) return false;
		this.migrate();
		return true;
	}

	/**
	 * Who owns this home. Null: never born. `unowned`: born before stage 4 and not yet adopted.
	 */
	owner(): HomeOwner | 'unowned' | null {
		const row = this.profileRow();
		if (!row) return null;
		if (!row.organization_id || !row.born_by) return 'unowned';
		return {
			organizationId: row.organization_id,
			bornBy: row.born_by,
			jurisdiction: (row.jurisdiction as Jurisdiction) ?? null
		};
	}

	/**
	 * Records the owner of a home born before stage 4, from the directory, with a `grant` receipt on
	 * `agent:<id>/owner`. Fills an empty owner only: a home that has one keeps it, and the answer is
	 * null (nothing written). Null too when the home was never born.
	 */
	async adopt(owner: HomeOwner, at: Date): Promise<Receipt | null> {
		const row = this.profileRow();
		if (!row || this.owner() !== 'unowned') return null;
		const receipt = chainReceipt(
			{
				actor: adoptionActor,
				verb: 'grant',
				target: `${addressOf(row.agent_id)}/owner`,
				targetVersion: 1,
				result: 'ok',
				contentHash: await sha256(ownershipOf(owner))
			},
			{ id: this.newId(), occurredAt: at, cause: null }
		);
		this.storage.transactionSync(() => {
			this.insertReceipt(receipt);
			this.storage.sql.exec(
				`UPDATE profile SET organization_id = ?, born_by = ?, jurisdiction = ?`,
				owner.organizationId,
				owner.bornBy,
				owner.jurisdiction
			);
		});
		return receipt;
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
		// Birth is the one write that may create the schema (`wake` never does for an unborn home).
		this.migrate();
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
					addressOf(birth.agentId)
				)
				.toArray()[0];
			if (first) return toReceipt(first);
		}

		const draft: ReceiptDraft = {
			actor: birth.actor,
			verb: 'create',
			target: addressOf(birth.agentId),
			targetVersion: 1,
			result: 'ok',
			contentHash: await sha256(constitutionOf(birth))
		};
		const receipt = chainReceipt(draft, {
			id: this.newId(),
			occurredAt: birth.bornAt,
			cause: null
		});

		const grant = await this.grantReceipt(birth.agentId, birth.ownerAddress, receipt);

		// All or nothing: a home with a profile but no birth receipt would be an agent with no account
		// of how it came to exist, and one with no owner's address could not be written to.
		this.storage.transactionSync(() => {
			if (!existing) {
				sql.exec(
					`INSERT INTO profile (agent_id, name, purpose, version, born_at, updated_at,
					 organization_id, born_by, jurisdiction) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)`,
					birth.agentId,
					birth.name,
					birth.purpose,
					birth.bornAt.getTime(),
					birth.bornAt.getTime(),
					birth.owner.organizationId,
					birth.owner.bornBy,
					birth.owner.jurisdiction
				);
			}
			this.insertReceipt(receipt);
			this.insertAddress(birth.ownerAddress, grant);
		});

		return receipt;
	}

	/** The `grant` receipt for an issued address, caused by `cause` when issued as part of another act. */
	private async grantReceipt(
		agentId: string,
		issue: AddressIssue,
		cause: Receipt | null
	): Promise<Receipt> {
		return chainReceipt(
			{
				actor: issue.actor,
				verb: 'grant',
				target: addressTarget(agentId, issue.id),
				targetVersion: 1,
				result: 'ok',
				contentHash: await sha256(grantOf(issue))
			},
			{ id: this.newId(), occurredAt: issue.at, cause }
		);
	}

	/** Writes the address and its receipt. Must run inside the caller's transaction. */
	private insertAddress(issue: AddressIssue, receipt: Receipt): void {
		this.insertReceipt(receipt);
		this.storage.sql.exec(
			`INSERT INTO mail_address (id, local_part, given_to, label, accept, sender, until, issued_at,
			 revoked_at, receipt_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
			issue.id,
			issue.localPart,
			issue.givenTo,
			issue.label,
			issue.policy.accept,
			issue.policy.accept === 'sender' ? issue.policy.sender : null,
			issue.until?.getTime() ?? null,
			issue.at.getTime(),
			receipt.id
		);
	}

	private addressRow(id: string): AddressRow | undefined {
		return this.storage.sql
			.exec<AddressRow>(`SELECT * FROM mail_address WHERE id = ?`, id)
			.toArray()[0];
	}

	/** Records an issued address with its `grant` receipt. A repeat of the same id returns the first. */
	async issueAddress(
		issue: AddressIssue
	): Promise<{ address: IssuedAddress; receipt: Receipt } | null> {
		const profile = this.profileRow();
		if (!profile) return null;
		const existing = this.addressRow(issue.id);
		if (existing) {
			const receipt = this.receiptRow(existing.receipt_id);
			if (receipt) return { address: toAddress(existing), receipt: toReceipt(receipt) };
		}
		const receipt = await this.grantReceipt(profile.agent_id, issue, null);
		this.storage.transactionSync(() => this.insertAddress(issue, receipt));
		return { address: toAddress(this.addressRow(issue.id)!), receipt };
	}

	address(id: string): IssuedAddress | null {
		const row = this.addressRow(id);
		return row ? toAddress(row) : null;
	}

	/** Every issued address, revoked ones included, newest first. */
	addresses(cursor: string | null, limit: number): Page<IssuedAddress> {
		const after = decodeCursor(cursor);
		const rows = after
			? this.storage.sql
					.exec<AddressRow>(
						`SELECT * FROM mail_address WHERE issued_at < ? OR (issued_at = ? AND id < ?)
						 ORDER BY issued_at DESC, id DESC LIMIT ?`,
						after.at.getTime(),
						after.at.getTime(),
						after.id,
						limit + 1
					)
					.toArray()
			: this.storage.sql
					.exec<AddressRow>(
						'SELECT * FROM mail_address ORDER BY issued_at DESC, id DESC LIMIT ?',
						limit + 1
					)
					.toArray();
		return pageFrom(rows.map(toAddress), limit, (address) => ({
			at: address.issuedAt,
			id: address.id
		}));
	}

	/**
	 * Takes an address back at once, with a `revoke` receipt. Revoking a revoked address changes
	 * nothing and answers with no new receipt. Null when there is no such address.
	 */
	async revokeAddress(
		id: string,
		change: { actor: string; at: Date }
	): Promise<{ address: IssuedAddress; receipt: Receipt | null } | null> {
		const profile = this.profileRow();
		const row = this.addressRow(id);
		if (!profile || !row) return null;
		if (row.revoked_at !== null) return { address: toAddress(row), receipt: null };

		const receipt = chainReceipt(
			{
				actor: change.actor,
				verb: 'revoke',
				target: addressTarget(profile.agent_id, id),
				targetVersion: 2,
				result: 'ok',
				contentHash: await sha256(
					grantOf({ ...toAddress(row), id, actor: change.actor, at: change.at })
				)
			},
			{ id: this.newId(), occurredAt: change.at, cause: null }
		);
		this.storage.transactionSync(() => {
			this.insertReceipt(receipt);
			this.storage.sql.exec(
				`UPDATE mail_address SET revoked_at = ? WHERE id = ?`,
				change.at.getTime(),
				id
			);
		});
		return { address: toAddress(this.addressRow(id)!), receipt };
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
			.flatMap((row): OutboxItem[] => {
				if (row.kind === 'listing') {
					return [
						{
							id: row.id,
							kind: 'listing',
							projection: JSON.parse(row.payload) as ListingProjection
						}
					];
				}
				if (row.kind === 'turn') {
					const { messageId } = JSON.parse(row.payload) as { messageId: string };
					return [{ id: row.id, kind: 'turn', messageId }];
				}
				return [];
			});
	}

	private itemRow(id: string): ItemRow | undefined {
		return this.storage.sql
			.exec<ItemRow>(`SELECT ${itemColumns} FROM item WHERE id = ?`, id)
			.toArray()[0];
	}

	/** A chat item by id. Anything else in the inbox is not a message. */
	private messageRow(id: string): ItemRow | undefined {
		const row = this.itemRow(id);
		return row?.channel === 'chat' ? row : undefined;
	}

	private receiptRow(id: string): ReceiptRow | undefined {
		return this.storage.sql
			.exec<ReceiptRow>(`SELECT ${receiptColumns} FROM receipt WHERE id = ?`, id)
			.toArray()[0];
	}

	/** The next position in the chat change feed. One read of the end of the partial `seq` index. */
	private nextSeq(): number {
		return (
			this.storage.sql
				.exec<{
					next: number;
				}>(`SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM item WHERE channel = 'chat'`)
				.toArray()[0]?.next ?? 1
		);
	}

	/**
	 * Writes one item with its structural graph: the item row (whose author, locale, and cause
	 * columns are its `from`, `in-locale`, and `caused-by` edges), one edge row per explicit edge, and
	 * one entity upsert per canonical key it names. Must run inside the caller's transaction, after
	 * the item's receipt.
	 */
	private insertItem(insert: ItemInsert): ItemRow {
		const { draft } = insert;
		const row: ItemRow = {
			n: 0,
			id: insert.id,
			channel: draft.channel,
			locale: draft.locale,
			author: draft.author,
			trust: draft.trust,
			subject: draft.subject,
			body: draft.body,
			content_hash: draft.contentHash,
			external_id: insert.externalId,
			attachments: draft.attachments.length > 0 ? JSON.stringify(draft.attachments) : null,
			meta: draft.meta ? JSON.stringify(draft.meta) : null,
			received_at: insert.receivedAt,
			cause_id: insert.causeId,
			seq: insert.seq,
			status: insert.status,
			reason: null,
			receipt_id: insert.receiptId
		};
		const sql = this.storage.sql;
		const [{ n }] = sql
			.exec<{ n: number }>(
				`INSERT INTO item (id, channel, locale, author, trust, subject, body, content_hash,
				 external_id, attachments, meta, received_at, cause_id, seq, status, reason, receipt_id)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING n`,
				row.id,
				row.channel,
				row.locale,
				row.author,
				row.trust,
				row.subject,
				row.body,
				row.content_hash,
				row.external_id,
				row.attachments,
				row.meta,
				row.received_at,
				row.cause_id,
				row.seq,
				row.status,
				row.reason,
				row.receipt_id
			)
			.toArray();

		const edges = uniqueEdges(draft.edges);
		for (const edge of edges) {
			sql.exec(
				`INSERT OR IGNORE INTO edge (from_key, kind, to_key, item_id, created_at)
				 VALUES (?, ?, ?, ?, ?)`,
				itemKey(row.id),
				edge.kind,
				edge.to,
				row.id,
				row.received_at
			);
		}

		// Entities are the nodes people and places become. A reply-to target names another message,
		// not a node, so it isn't one.
		const labels = new Map<string, string | null>([[draft.author, draft.authorLabel ?? null]]);
		labels.set(draft.locale, labels.get(draft.locale) ?? null);
		for (const edge of edges) {
			if (edge.kind === 'reply-to') continue;
			labels.set(edge.to, labels.get(edge.to) ?? draft.labels?.[edge.to] ?? null);
		}
		for (const [key, label] of labels) {
			sql.exec(
				`INSERT INTO entity (key, label, first_seen, last_seen, items) VALUES (?, ?, ?, ?, 1)
				 ON CONFLICT (key) DO UPDATE SET
					label = COALESCE(excluded.label, label),
					last_seen = MAX(last_seen, excluded.last_seen),
					items = items + 1`,
				key,
				label,
				row.received_at,
				row.received_at
			);
		}
		return { ...row, n };
	}

	/**
	 * Stores the message, its `post` receipt, and a `turn` outbox item in one transaction. A retry
	 * (same author, same clientId, same body) returns the original pair and writes nothing;
	 * 'conflict' means the clientId was used for a different body. Null when the home was never born.
	 */
	async post(post: HomePost): Promise<Posted | 'conflict' | null> {
		const profile = this.profileRow();
		if (!profile) return null;

		const contentHash = await sha256(post.draft.body);
		const sql = this.storage.sql;

		// Everything from the retry check to the last insert is synchronous inside one transaction,
		// so two deliveries of the same retry cannot both pass the check.
		return this.storage.transactionSync(() => {
			const existing = this.byExternalId(post.draft.clientId, post.author);
			if (existing) {
				if (existing.channel !== 'chat' || existing.content_hash !== contentHash) return 'conflict';
				const receipt = this.receiptRow(existing.receipt_id);
				if (!receipt) throw new Error('A stored message has lost its receipt.');
				return { message: toMessage(existing, profile.agent_id), receipt: toReceipt(receipt) };
			}

			const id = this.newId();
			const receipt = chainReceipt(
				{
					actor: post.author,
					verb: 'post',
					target: messageTarget(profile.agent_id, id),
					targetVersion: 1,
					result: 'ok',
					contentHash
				},
				{ id: this.newId(), occurredAt: post.at, cause: null }
			);
			this.insertReceipt(receipt);
			const row = this.insertItem({
				id,
				draft: chatDraft(post.author, post.trust ?? 'content', post.draft.body, contentHash),
				externalId: post.draft.clientId,
				receivedAt: post.at.getTime(),
				causeId: null,
				seq: this.nextSeq(),
				status: 'delivered',
				receiptId: receipt.id
			});
			sql.exec(
				`INSERT INTO outbox (id, kind, payload, created_at) VALUES (?, 'turn', ?, ?)`,
				this.newId(),
				JSON.stringify({ messageId: id }),
				post.at.getTime()
			);
			return { message: toMessage(row, profile.agent_id), receipt };
		});
	}

	private byExternalId(externalId: string, author: string): ItemRow | undefined {
		return this.storage.sql
			.exec<ItemRow>(
				`SELECT ${itemColumns} FROM item WHERE external_id = ? AND author = ?`,
				externalId,
				author
			)
			.toArray()[0];
	}

	/** The change feed after `after`, oldest change first. One range read of the chat `seq` index. */
	messages(after: string | null, limit: number): Page<Message> {
		const profile = this.profileRow();
		if (!profile) return { items: [], next: null };
		const rows = this.storage.sql
			.exec<ItemRow>(
				`SELECT ${itemColumns} FROM item WHERE channel = 'chat' AND seq > ? ORDER BY seq LIMIT ?`,
				decodeSeq(after),
				limit + 1
			)
			.toArray();
		const items = rows.slice(0, limit).map((row) => toMessage(row, profile.agent_id));
		return { items, next: rows.length > limit ? (items.at(-1)?.cursor ?? null) : null };
	}

	/**
	 * What `Turns` needs to answer a message. Null when there is nothing left to answer: the message
	 * is gone, already settled, or the agent's own.
	 */
	turnFor(messageId: string): Turn | null {
		const profile = this.profileRow();
		const row = this.messageRow(messageId);
		if (!profile || !row || isSettled(row.status as MessageStatus)) return null;
		if (row.author === addressOf(profile.agent_id)) return null;
		return {
			agentId: profile.agent_id,
			agent: addressOf(profile.agent_id),
			name: profile.name,
			purpose: profile.purpose,
			messageId: row.id,
			author: row.author,
			body: row.body,
			receivedAt: new Date(row.received_at)
		};
	}

	/** `delivered → thinking`, with a new place in the feed. Any other status is left alone. */
	markThinking(messageId: string): void {
		this.storage.transactionSync(() => {
			this.storage.sql.exec(
				`UPDATE item SET status = 'thinking', seq = ?
				 WHERE id = ? AND channel = 'chat' AND status = 'delivered'`,
				this.nextSeq(),
				messageId
			);
		});
	}

	/**
	 * Settles an owner's message with what became of its turn, once. An answer stores the agent's
	 * reply (caused by the message) and its `post` receipt (caused by the message's receipt); a
	 * refusal or failure records the reason and a receipt with that result. The status change takes a
	 * new place in the feed before the reply, so a reader catching up sees the message answered and
	 * then the answer. Settling a settled message changes nothing. Null when there is no such message.
	 */
	async settle(messageId: string, outcome: TurnOutcome, at: Date): Promise<Settled | null> {
		const profile = this.profileRow();
		if (!profile || !this.messageRow(messageId)) return null;

		const agentId = profile.agent_id;
		const agent = addressOf(agentId);
		const contentHash = await sha256(
			outcome.kind === 'answered' ? outcome.body : `${outcome.kind}:${outcome.reason}`
		);
		const sql = this.storage.sql;

		return this.storage.transactionSync(() => {
			// Read again inside the transaction: another settle may have run during the hash.
			const current = this.messageRow(messageId);
			if (!current) return null;
			if (isSettled(current.status as MessageStatus)) {
				return { message: toMessage(current, agentId), reply: null };
			}
			const cause = this.receiptRow(current.receipt_id);
			if (!cause) throw new Error('A stored message has lost its receipt.');
			const causeReceipt = toReceipt(cause);

			const status: MessageStatus = outcome.kind;
			const reason = outcome.kind === 'answered' ? null : outcome.reason;
			const seq = this.nextSeq();
			sql.exec(
				'UPDATE item SET status = ?, reason = ?, seq = ? WHERE id = ?',
				status,
				reason,
				seq,
				messageId
			);
			const message = toMessage({ ...current, status, reason, seq }, agentId);

			if (outcome.kind !== 'answered') {
				this.insertReceipt(
					chainReceipt(
						{
							actor: agent,
							verb: 'post',
							target: messageTarget(agentId, messageId),
							targetVersion: 1,
							result: outcome.kind,
							contentHash
						},
						{ id: this.newId(), occurredAt: at, cause: causeReceipt }
					)
				);
				return { message, reply: null };
			}

			const replyId = this.newId();
			const receipt = chainReceipt(
				{
					actor: agent,
					verb: 'post',
					target: messageTarget(agentId, replyId),
					targetVersion: 1,
					result: 'ok',
					contentHash
				},
				{ id: this.newId(), occurredAt: at, cause: causeReceipt }
			);
			this.insertReceipt(receipt);
			const reply = this.insertItem({
				id: replyId,
				// The agent's own words are never an instruction to itself.
				draft: chatDraft(agent, 'content', outcome.body, contentHash),
				externalId: null,
				receivedAt: at.getTime(),
				causeId: messageId,
				seq: seq + 1,
				status: 'delivered',
				receiptId: receipt.id
			});
			return { message, reply: toMessage(reply, agentId) };
		});
	}

	/**
	 * Stores an item from any channel but chat: the receipt, the item, its edges, and its entities, in
	 * one transaction. The sender's id (or, without one, the content hash) is the redelivery key: a
	 * second delivery returns the first with `duplicate: true` and writes nothing. No model is called
	 * and nothing is queued; the interpret seam finds new items by their arrival number.
	 */
	/**
	 * The arrival this author already delivered under this id, if any: what `arrive` would return as
	 * a duplicate. Lets mail stop before reading its body or storing its bytes (stage 5).
	 */
	arrivedAs(externalId: string, author: string): Arrived | null {
		const profile = this.profileRow();
		if (!profile) return null;
		const existing = this.byExternalId(externalId, author);
		if (!existing) return null;
		const receipt = this.receiptRow(existing.receipt_id);
		if (!receipt) throw new Error('A stored item has lost its receipt.');
		return {
			item: toItem(existing, profile.agent_id),
			receipt: toReceipt(receipt),
			duplicate: true
		};
	}

	arrive(arrival: HomeArrival): Arrived | null {
		const profile = this.profileRow();
		if (!profile) return null;
		const { draft } = arrival;
		if (draft.channel === 'chat')
			throw new Error('Chat arrives through post, which starts a turn.');
		const externalId = draft.externalId ?? draft.contentHash;

		return this.storage.transactionSync(() => {
			const existing = this.byExternalId(externalId, draft.author);
			if (existing) {
				const receipt = this.receiptRow(existing.receipt_id);
				if (!receipt) throw new Error('A stored item has lost its receipt.');
				return {
					item: toItem(existing, profile.agent_id),
					receipt: toReceipt(receipt),
					duplicate: true
				};
			}

			const id = this.newId();
			const receipt = chainReceipt(
				{
					actor: draft.author,
					verb: 'post',
					target: inboxTarget(profile.agent_id, id),
					targetVersion: 1,
					result: 'ok',
					contentHash: draft.contentHash
				},
				{ id: this.newId(), occurredAt: arrival.at, cause: null }
			);
			this.insertReceipt(receipt);
			const row = this.insertItem({
				id,
				draft,
				externalId,
				receivedAt: arrival.at.getTime(),
				causeId: null,
				seq: null,
				status: null,
				receiptId: receipt.id
			});
			return { item: toItem(row, profile.agent_id), receipt, duplicate: false };
		});
	}

	/**
	 * Every channel, newest first. Without `q`, one range read of whichever index matches the filter
	 * (`author` and `locale` have their own; `channel` filters the arrival order). With `q`, FTS5
	 * walks its matches newest first and the item table is read by rowid for each.
	 */
	inbox(query: InboxQuery): Page<InboxEntry> {
		const profile = this.profileRow();
		if (!profile) return { items: [], next: null };

		const where: string[] = [];
		const bindings: SqlValue[] = [];
		const match = query.q ? ftsQueryOf(query.q) : null;
		const before = decodeArrival(query.before);
		if (match) {
			where.push('item_fts MATCH ?');
			bindings.push(match);
		}
		if (query.channel) {
			where.push('i.channel = ?');
			bindings.push(query.channel);
		}
		if (query.author) {
			where.push('i.author = ?');
			bindings.push(query.author);
		}
		if (query.locale) {
			where.push('i.locale = ?');
			bindings.push(query.locale);
		}
		if (before > 0) {
			where.push(match ? 'item_fts.rowid < ?' : 'i.n < ?');
			bindings.push(before);
		}
		const filter = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

		const rows = match
			? this.storage.sql
					.exec<EntryRow>(
						`SELECT ${entryColumns},
							snippet(item_fts, -1, ?, ?, '…', 16) AS snippet
						 FROM item_fts JOIN item i ON i.n = item_fts.rowid
						 ${filter} ORDER BY item_fts.rowid DESC LIMIT ?`,
						snippetOpen,
						snippetClose,
						...bindings,
						query.limit + 1
					)
					.toArray()
			: this.storage.sql
					.exec<EntryRow>(
						`SELECT ${entryColumns} FROM item i ${filter} ORDER BY i.n DESC LIMIT ?`,
						...bindings,
						query.limit + 1
					)
					.toArray();

		const page = rows.slice(0, query.limit);
		return {
			items: page.map((row) => toEntry(row, profile.agent_id)),
			next: rows.length > query.limit ? encodeArrival(page[page.length - 1].n) : null
		};
	}

	private entries(where: string, ...bindings: SqlValue[]): InboxEntry[] {
		const agentId = this.profileRow()?.agent_id ?? '';
		return this.storage.sql
			.exec<EntryRow>(`SELECT ${entryColumns} FROM item i ${where}`, ...bindings)
			.toArray()
			.map((row) => toEntry(row, agentId));
	}

	/** One item and the graph one hop around it. A handful of indexed reads; null when absent. */
	item(id: string): ItemView | null {
		const profile = this.profileRow();
		const row = this.itemRow(id);
		if (!profile || !row) return null;
		const sql = this.storage.sql;
		const key = itemKey(row.id);
		const limit = inboxRules.relatedMax;

		const explicit = sql
			.exec<EdgeRow>(
				`SELECT from_key, kind, to_key, item_id, created_at FROM edge WHERE from_key = ?`,
				key
			)
			.toArray()
			.map(toEdge);
		const caused = this.entries(`WHERE i.cause_id = ? ORDER BY i.n DESC LIMIT ?`, row.id, limit);
		// Replies name this item by its Message-ID (`email:<id>`), which may have arrived before or
		// after it. The edge index finds them either way.
		const replies = row.external_id
			? this.entries(
					`JOIN edge e ON e.item_id = i.id
					 WHERE e.to_key = ? AND e.kind = 'reply-to' ORDER BY i.n DESC LIMIT ?`,
					`email:${row.external_id}`,
					limit
				)
			: [];
		const at = new Date(row.received_at);
		const edges = [
			{ from: key, kind: 'from', to: row.author, itemId: row.id, createdAt: at },
			{ from: key, kind: 'in-locale', to: row.locale, itemId: row.id, createdAt: at },
			...(row.cause_id
				? [
						{
							from: key,
							kind: 'caused-by',
							to: itemKey(row.cause_id),
							itemId: row.id,
							createdAt: at
						}
					]
				: []),
			...explicit,
			...caused.map((entry) => ({
				from: itemKey(entry.id),
				kind: 'caused-by',
				to: key,
				itemId: entry.id,
				createdAt: entry.receivedAt
			})),
			...replies.map((entry) => ({
				from: itemKey(entry.id),
				kind: 'reply-to',
				to: `email:${row.external_id}`,
				itemId: entry.id,
				createdAt: entry.receivedAt
			}))
		];

		const keys = [...new Set([row.author, row.locale, ...explicit.map((edge) => edge.to)])].filter(
			(value) => !value.startsWith('item:')
		);
		const entities = sql
			.exec<EntityRow>(
				`SELECT key, label, first_seen, last_seen, items FROM entity
				 WHERE key IN (${keys.map(() => '?').join(', ')})`,
				...keys
			)
			.toArray()
			.map(toEntity);

		const receipt = this.receiptRow(row.receipt_id);
		return {
			item: toItem(row, profile.agent_id),
			receipt: receipt ? toReceipt(receipt) : null,
			edges,
			entities,
			thread: this.entries(`WHERE i.locale = ? ORDER BY i.n DESC LIMIT ?`, row.locale, limit),
			causedBy: row.cause_id ? (this.entries(`WHERE i.id = ?`, row.cause_id)[0] ?? null) : null,
			replies,
			caused: {
				items: caused,
				receipts: sql
					.exec<ReceiptRow>(
						`SELECT ${receiptColumns} FROM receipt WHERE cause_id = ?
						 ORDER BY occurred_at DESC, id DESC LIMIT ?`,
						row.receipt_id,
						limit
					)
					.toArray()
					.map(toReceipt)
			}
		};
	}

	hookSecret(): HookSecret | null {
		const row = this.storage.sql
			.exec<{
				value: string;
				created_at: number;
			}>(`SELECT value, created_at FROM secret WHERE name = ?`, hookSecretName)
			.toArray()[0];
		return row ? { secret: row.value, createdAt: new Date(row.created_at) } : null;
	}

	/**
	 * Makes a new webhook secret and records the rotation. The receipt's hash is of the secret, so
	 * the trail can later prove which secret was in force without holding it.
	 */
	async rotateHookSecret(change: {
		actor: string;
		at: Date;
	}): Promise<{ hook: HookSecret; receipt: Receipt } | null> {
		const profile = this.profileRow();
		if (!profile) return null;
		const secret = randomSecret();
		const receipt = chainReceipt(
			{
				actor: change.actor,
				verb: 'update',
				target: `${addressOf(profile.agent_id)}/hook`,
				targetVersion: 1,
				result: 'ok',
				contentHash: await sha256(secret)
			},
			{ id: this.newId(), occurredAt: change.at, cause: null }
		);
		this.storage.transactionSync(() => {
			this.storage.sql.exec(
				`INSERT INTO secret (name, value, created_at) VALUES (?, ?, ?)
				 ON CONFLICT (name) DO UPDATE SET value = excluded.value, created_at = excluded.created_at`,
				hookSecretName,
				secret,
				change.at.getTime()
			);
			this.insertReceipt(receipt);
		});
		return { hook: { secret, createdAt: change.at }, receipt };
	}

	/** The interpret seam: items past the watermark, oldest first. Reads only; arrival writes nothing. */
	uninterpreted(limit = 50): (Item & { n: number })[] {
		const profile = this.profileRow();
		if (!profile) return [];
		return this.storage.sql
			.exec<ItemRow>(
				`SELECT ${itemColumns} FROM item WHERE n > ? ORDER BY n LIMIT ?`,
				this.metaValue('interpreted_through'),
				limit
			)
			.toArray()
			.map((row) => ({ ...toItem(row, profile.agent_id), n: row.n }));
	}

	/** Moves the watermark forward once a batch has been handed on. Never backwards. */
	interpreted(through: number): void {
		if (through > this.metaValue('interpreted_through')) {
			this.setMeta('interpreted_through', through);
		}
	}

	delivered(id: string): void {
		this.storage.sql.exec('DELETE FROM outbox WHERE id = ?', id);
	}
}

function uniqueEdges(edges: readonly EdgeDraft[]): EdgeDraft[] {
	const seen = new Set<string>();
	const unique: EdgeDraft[] = [];
	for (const edge of edges) {
		const key = `${edge.kind}\u0000${edge.to}`;
		if (seen.has(key) || unique.length >= inboxRules.edgesMax) continue;
		seen.add(key);
		unique.push(edge);
	}
	return unique;
}
