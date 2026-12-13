import { addressOf, type AgentId } from '../../domain/agent';
import {
	chatLocale,
	inboxRules,
	previewOf,
	type Attachment,
	type Edge,
	type Entity,
	type InboxEntry,
	type Item,
	type SnippetPart,
	type Trust
} from '../../domain/item';
import type { Message, MessageAnswering, MessageStatus } from '../../domain/message';

// The inbox's tables inside one agent's home, and how their rows become domain values. Migration 4
// in `agent-store.ts` creates them; this file is their one description.
//
// One **item** table holds everything that arrived, on every channel (ADR 0004's "source", stored
// once). Its indexes are the structural graph's cheapest edges:
//
//   item_external_idx (external_id, author)  the retry/redelivery key, until home migration 8
//                                            (stage 9). Since then an item with a sender's id has an
//                                            id derived from it (`itemIdOf`), so `id` is the key,
//                                            and item_legacy_external_idx keeps the check for items
//                                            stored before it.
//   item_author_idx   (author, n)            `from`: everything from person X, newest first
//   item_locale_idx   (locale, n)            `in-locale`: the thread or conversation, newest first
//   item_chat_seq_idx (seq) WHERE chat       the chat change feed (chat items only pay for it)
//   item_cause_idx    (cause_id) WHERE set   `caused-by`: what this item caused (replies only pay)
//
// So `from`, `in-locale`, and `caused-by` are read from item columns and cost no edge rows. The
// `edge` table holds only what an item's own columns can't say: `reply-to`, `sent-to`, `mentions`.
// An `entity` row is written on first sight and again only for a new label; when it was last seen,
// and by how many items, is read from these same indexes (stage 9).
// The `graph_edge` view unions both, so the graph reads as one table of edges.
//
// Full-text search is an FTS5 *external-content* table over `item`: it indexes subject and body
// without storing a second copy of either, and triggers keep it in step. `columnsize=0` drops the
// per-row size table (no BM25 ranking needed: the inbox is newest first), which saves a row written
// per arrival.

export const inboxMigration: readonly string[] = [
	`CREATE TABLE item (
		n INTEGER PRIMARY KEY,
		id TEXT NOT NULL UNIQUE,
		channel TEXT NOT NULL,
		locale TEXT NOT NULL,
		author TEXT NOT NULL,
		trust TEXT NOT NULL,
		subject TEXT,
		body TEXT NOT NULL,
		content_hash TEXT NOT NULL,
		external_id TEXT,
		attachments TEXT,
		meta TEXT,
		received_at INTEGER NOT NULL,
		cause_id TEXT REFERENCES item (id),
		seq INTEGER,
		status TEXT,
		reason TEXT,
		receipt_id TEXT NOT NULL REFERENCES receipt (id)
	)`,
	`CREATE UNIQUE INDEX item_external_idx ON item (external_id, author)`,
	`CREATE INDEX item_author_idx ON item (author, n)`,
	`CREATE INDEX item_locale_idx ON item (locale, n)`,
	`CREATE UNIQUE INDEX item_chat_seq_idx ON item (seq) WHERE channel = 'chat'`,
	`CREATE INDEX item_cause_idx ON item (cause_id) WHERE cause_id IS NOT NULL`,
	// "What did this cause?" also follows receipts: everything caused by an item's receipt.
	`CREATE INDEX receipt_cause_idx ON receipt (cause_id) WHERE cause_id IS NOT NULL`,
	`CREATE TABLE edge (
		from_key TEXT NOT NULL,
		kind TEXT NOT NULL,
		to_key TEXT NOT NULL,
		item_id TEXT NOT NULL,
		created_at INTEGER NOT NULL,
		PRIMARY KEY (from_key, kind, to_key)
	) WITHOUT ROWID`,
	`CREATE INDEX edge_to_idx ON edge (to_key, kind)`,
	`CREATE TABLE entity (
		key TEXT PRIMARY KEY,
		label TEXT,
		first_seen INTEGER NOT NULL,
		last_seen INTEGER NOT NULL,
		items INTEGER NOT NULL
	) WITHOUT ROWID`,
	// Secrets the home holds for itself: today the webhook signing secret.
	`CREATE TABLE secret (
		name TEXT PRIMARY KEY,
		value TEXT NOT NULL,
		created_at INTEGER NOT NULL
	)`,
	// The chat conversation moves into the item store, ids, order, and change-feed positions intact,
	// so a client holding a message id or a cursor carries on as if nothing happened.
	`INSERT INTO item (id, channel, locale, author, trust, subject, body, content_hash, external_id,
		attachments, meta, received_at, cause_id, seq, status, reason, receipt_id)
	 SELECT id, 'chat', '${chatLocale}', author,
		CASE WHEN author LIKE 'user:%' THEN 'instruction' ELSE 'content' END,
		NULL, body, content_hash, client_id, NULL, NULL, created_at, cause_id, seq, status, reason,
		receipt_id
	 FROM message ORDER BY created_at, seq`,
	`DROP TABLE message`,
	`INSERT INTO entity (key, label, first_seen, last_seen, items)
	 SELECT key, NULL, MIN(at), MAX(at), COUNT(*) FROM (
		SELECT author AS key, received_at AS at FROM item
		UNION ALL SELECT locale, received_at FROM item WHERE locale <> author
	 ) GROUP BY key`,
	`CREATE VIRTUAL TABLE item_fts USING fts5(
		subject, body,
		content = 'item', content_rowid = 'n',
		tokenize = 'porter unicode61 remove_diacritics 2',
		columnsize = 0
	)`,
	`CREATE TRIGGER item_fts_insert AFTER INSERT ON item BEGIN
		INSERT INTO item_fts (rowid, subject, body) VALUES (new.n, new.subject, new.body);
	END`,
	`CREATE TRIGGER item_fts_delete AFTER DELETE ON item BEGIN
		INSERT INTO item_fts (item_fts, rowid, subject, body) VALUES ('delete', old.n, old.subject, old.body);
	END`,
	`CREATE TRIGGER item_fts_update AFTER UPDATE OF subject, body ON item BEGIN
		INSERT INTO item_fts (item_fts, rowid, subject, body) VALUES ('delete', old.n, old.subject, old.body);
		INSERT INTO item_fts (rowid, subject, body) VALUES (new.n, new.subject, new.body);
	END`,
	`INSERT INTO item_fts (item_fts) VALUES ('rebuild')`,
	`CREATE VIEW graph_edge AS
		SELECT 'item:' || id AS from_key, 'from' AS kind, author AS to_key, id AS item_id,
			received_at AS created_at FROM item
		UNION ALL SELECT 'item:' || id, 'in-locale', locale, id, received_at FROM item
		UNION ALL SELECT 'item:' || id, 'caused-by', 'item:' || cause_id, id, received_at
			FROM item WHERE cause_id IS NOT NULL
		UNION ALL SELECT from_key, kind, to_key, item_id, created_at FROM edge`
];

export type ItemRow = {
	n: number;
	id: string;
	channel: string;
	locale: string;
	author: string;
	trust: string;
	subject: string | null;
	body: string;
	content_hash: string;
	external_id: string | null;
	attachments: string | null;
	meta: string | null;
	received_at: number;
	cause_id: string | null;
	seq: number | null;
	status: string | null;
	reason: string | null;
	receipt_id: string;
};

/** A list row: the body cut to what a preview needs, plus the search snippet when there is one. */
export type EntryRow = Omit<ItemRow, 'body' | 'meta'> & { head: string; snippet?: string | null };

export const itemColumns = `n, id, channel, locale, author, trust, subject, body, content_hash,
	external_id, attachments, meta, received_at, cause_id, seq, status, reason, receipt_id`;

/** Every column but body and meta, prefixed with `i.`, plus enough of the body to preview. */
export const entryColumns = `i.n, i.id, i.channel, i.locale, i.author, i.trust, i.subject,
	i.content_hash, i.external_id, i.attachments, i.received_at, i.cause_id, i.seq, i.status,
	i.reason, i.receipt_id, substr(i.body, 1, ${inboxRules.previewMax * 2}) AS head`;

export type EdgeRow = {
	from_key: string;
	kind: string;
	to_key: string;
	item_id: string;
	created_at: number;
};

/**
 * What an entity row holds that is read. `last_seen` and `items` stay in the table, unwritten since
 * stage 9: they are computed from the items that name the key (`AgentStore.entitySeen`).
 */
export type EntityRow = {
	key: string;
	label: string | null;
	first_seen: number;
};

// Cursors are opaque base64url. The inbox's is `i<n>`, the arrival number of the last item on the
// page, and anything unreadable is "from the start", never an error. The chat's two name their
// agent and refuse instead (agents stage 8): the feed's is `m<seq>.<tag>`, and the history's
// (`latest`, scrolling back) is `h<n>.<tag>`.
function encode(text: string): string {
	return btoa(text).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function decoded(cursor: string): string | null {
	try {
		return atob(cursor.replaceAll('-', '+').replaceAll('_', '/'));
	} catch {
		return null;
	}
}

function decode(cursor: string | null, prefix: string): number {
	if (!cursor) return 0;
	try {
		const match = new RegExp(`^${prefix}(\\d{1,15})$`).exec(
			atob(cursor.replaceAll('-', '+').replaceAll('_', '/'))
		);
		return match ? Number(match[1]) : 0;
	} catch {
		return 0;
	}
}

/** The last 8 characters of the agent id: not a secret, only "this agent's". */
export function cursorTag(agentId: AgentId): string {
	return agentId.slice(-8);
}

export const encodeSeq = (seq: number, tag: string) => encode(`m${seq}.${tag}`);
export const encodeHistory = (n: number, tag: string) => encode(`h${n}.${tag}`);

/**
 * Reads a chat feed cursor, strictly. Null is "none" (`seq: null`: from the start). A cursor issued
 * before stage 8 has no tag and reads `tagged: false`; the caller accepts it while it is not ahead
 * of the feed. Anything else that is not this agent's feed cursor is `{ ok: false }`.
 */
export function readFeedCursor(
	cursor: string | null,
	tag: string
): { ok: true; seq: number | null; tagged: boolean } | { ok: false } {
	if (cursor === null) return { ok: true, seq: null, tagged: false };
	const match = /^m(\d{1,15})(?:\.(.*))?$/s.exec(decoded(cursor) ?? '');
	if (!match) return { ok: false };
	if (match[2] === undefined) return { ok: true, seq: Number(match[1]), tagged: false };
	return match[2] === tag ? { ok: true, seq: Number(match[1]), tagged: true } : { ok: false };
}

/** Reads a history cursor, strictly. Null is "none" (`n: null`: the newest page). */
export function readHistoryCursor(
	cursor: string | null,
	tag: string
): { ok: true; n: number | null } | { ok: false } {
	if (cursor === null) return { ok: true, n: null };
	const match = /^h(\d{1,15})\.(.*)$/s.exec(decoded(cursor) ?? '');
	return match && match[2] === tag ? { ok: true, n: Number(match[1]) } : { ok: false };
}

export const encodeArrival = (n: number) => encode(`i${n}`);
export const decodeArrival = (cursor: string | null) => decode(cursor, 'i');

function json<T>(text: string | null, fallback: T): T {
	if (!text) return fallback;
	try {
		return JSON.parse(text) as T;
	} catch {
		return fallback;
	}
}

export function toItem(row: ItemRow, agentId: AgentId): Item {
	return {
		id: row.id,
		agent: addressOf(agentId),
		channel: row.channel,
		locale: row.locale,
		author: row.author,
		trust: row.trust as Trust,
		subject: row.subject,
		body: row.body,
		contentHash: row.content_hash,
		externalId: row.external_id,
		attachments: json<Attachment[]>(row.attachments, []),
		meta: json<Record<string, unknown> | null>(row.meta, null),
		receivedAt: new Date(row.received_at),
		causeId: row.cause_id,
		status: row.status,
		reason: row.reason,
		receiptId: row.receipt_id
	};
}

/** FTS5 marks hits with \u0001…\u0002; a client gets parts, never markup to escape. */
export const snippetOpen = '\u0001';
export const snippetClose = '\u0002';

export function snippetParts(snippet: string): SnippetPart[] {
	const parts: SnippetPart[] = [];
	for (const piece of snippet.split(snippetOpen)) {
		const close = piece.indexOf(snippetClose);
		if (close === -1) {
			if (piece) parts.push({ text: piece, hit: false });
			continue;
		}
		parts.push({ text: piece.slice(0, close), hit: true });
		if (close + 1 < piece.length) parts.push({ text: piece.slice(close + 1), hit: false });
	}
	return parts;
}

export function toEntry(row: EntryRow, agentId: AgentId): InboxEntry {
	return {
		id: row.id,
		agent: addressOf(agentId),
		channel: row.channel,
		locale: row.locale,
		author: row.author,
		trust: row.trust as Trust,
		subject: row.subject,
		contentHash: row.content_hash,
		externalId: row.external_id,
		attachments: json<Attachment[]>(row.attachments, []),
		receivedAt: new Date(row.received_at),
		causeId: row.cause_id,
		status: row.status,
		reason: row.reason,
		receiptId: row.receipt_id,
		preview: previewOf(row.head),
		snippet: row.snippet ? snippetParts(row.snippet) : null
	};
}

/**
 * A chat item, as the chat contract has always shown it (docs/neon/expo-client.md, "Chat"), with
 * `answering` on a reply to a mail or a webhook (stage 7).
 */
export function toMessage(row: ItemRow, agentId: AgentId): Message {
	return {
		id: row.id,
		agent: addressOf(agentId),
		author: row.author,
		body: row.body,
		createdAt: new Date(row.received_at),
		causeId: row.cause_id,
		status: (row.status ?? 'delivered') as MessageStatus,
		reason: row.reason,
		clientId: row.external_id,
		answering: json<{ answering?: MessageAnswering }>(row.meta, {}).answering ?? null,
		cursor: encodeSeq(row.seq ?? 0, cursorTag(agentId))
	};
}

export function toEdge(row: EdgeRow): Edge {
	return {
		from: row.from_key,
		kind: row.kind,
		to: row.to_key,
		itemId: row.item_id,
		createdAt: new Date(row.created_at)
	};
}

export function toEntity(row: EntityRow, seen: { lastSeen: number; items: number }): Entity {
	return {
		key: row.key,
		label: row.label,
		firstSeen: new Date(row.first_seen),
		lastSeen: new Date(seen.lastSeen),
		items: seen.items
	};
}
