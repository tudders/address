import { pageLimit, placeAddressOf, type ActorKey, type PlaceProfile } from '../../domain/place';
import { postIdOf, postTarget, threadTarget, type PlaceReceipt } from '../../domain/receipt';
import type { Page, Post, Thread } from '../../domain/thread';
import type {
	OpenResult,
	PlaceAction,
	PlaceOpening,
	Reply,
	ReplyResult,
	ThreadStart,
	ThreadStartResult
} from '../../ports/place-homes';

// The place's SQLite database: the headless forum. This is the logic of the `PlaceHome` Durable
// Object, written against the two storage calls it uses so it runs (and is tested) without the
// Workers runtime. The Durable Object is single-threaded, so `seq` and the receipt log are ordered
// without locks; every write is the row(s), the counters, and the receipt(s) in one transaction.
//
// Shape (ADR 0004 §2, "Places"):
//   place    — one row: what the place is, plus live counters kept in step with each write.
//   thread   — a conversation, listed most recently active first.
//   post     — append-only. `seq` is the place-wide order of receipt and never reused.
//   receipt  — append-only, with a cause chain. Same shape as an agent home's receipts.
//
// Schema changes are an ordered list of migrations, with the version stored in the place itself,
// as `AgentStore` does. Places cannot be enumerated, so each one brings itself up to date when it
// next wakes, and only once it was born (`scale.md` rule 11). Never edit a shipped migration; add a
// new one at the end.

const migrations: readonly (readonly string[])[] = [
	// 1. Places stage 1. IF NOT EXISTS because places born before versioning already have these.
	[
		`CREATE TABLE IF NOT EXISTS place (
			singleton INTEGER PRIMARY KEY DEFAULT 1 CHECK (singleton = 1),
			place_id TEXT NOT NULL,
			slug TEXT NOT NULL,
			title TEXT NOT NULL,
			description TEXT NOT NULL,
			type TEXT NOT NULL CHECK (type = 'genesis.collection'),
			visibility TEXT NOT NULL CHECK (visibility IN ('organisation', 'public')),
			version INTEGER NOT NULL,
			created_by TEXT NOT NULL,
			created_at INTEGER NOT NULL,
			thread_count INTEGER NOT NULL DEFAULT 0,
			post_count INTEGER NOT NULL DEFAULT 0,
			last_post_at INTEGER
		)`,
		`CREATE TABLE IF NOT EXISTS thread (
			id TEXT PRIMARY KEY,
			title TEXT NOT NULL,
			author TEXT NOT NULL,
			created_at INTEGER NOT NULL,
			last_post_at INTEGER NOT NULL,
			post_count INTEGER NOT NULL DEFAULT 0,
			opening_post_id TEXT NOT NULL
		)`,
		// Keyset listing, most recently active first: `(last_post_at, id) < cursor`.
		`CREATE INDEX IF NOT EXISTS thread_activity_idx ON thread (last_post_at DESC, id DESC)`,
		// AUTOINCREMENT, not a bare rowid: a seq is never handed out twice, even if a later stage
		// removes the newest post. The composite foreign key makes "a reply answers a post in the
		// same thread" a property of the schema, not just of the code that writes it.
		`CREATE TABLE IF NOT EXISTS post (
			seq INTEGER PRIMARY KEY AUTOINCREMENT,
			id TEXT NOT NULL UNIQUE,
			thread_id TEXT NOT NULL REFERENCES thread (id),
			reply_to TEXT,
			author TEXT NOT NULL,
			body TEXT NOT NULL,
			content_hash TEXT NOT NULL,
			created_at INTEGER NOT NULL,
			UNIQUE (id, thread_id),
			FOREIGN KEY (reply_to, thread_id) REFERENCES post (id, thread_id)
		)`,
		`CREATE INDEX IF NOT EXISTS post_thread_seq_idx ON post (thread_id, seq)`,
		// Append-only. A receipt is never updated or deleted, so rowid order is the order of receipt.
		`CREATE TABLE IF NOT EXISTS receipt (
			id TEXT PRIMARY KEY,
			actor TEXT NOT NULL,
			verb TEXT NOT NULL,
			target TEXT NOT NULL,
			target_version INTEGER NOT NULL,
			result TEXT NOT NULL,
			content_hash TEXT NOT NULL,
			occurred_at INTEGER NOT NULL,
			cause_id TEXT REFERENCES receipt (id),
			root_cause_id TEXT NOT NULL,
			depth INTEGER NOT NULL,
			witness TEXT NOT NULL,
			signature TEXT
		)`
	],
	// 2. Agents stage 6: the label is optional, and actions are committed with their results.
	[
		// One row, so the rebuild is one row. Nothing references `place`.
		`CREATE TABLE place_new (
			singleton INTEGER PRIMARY KEY DEFAULT 1 CHECK (singleton = 1),
			place_id TEXT NOT NULL,
			slug TEXT,
			title TEXT NOT NULL,
			description TEXT NOT NULL,
			type TEXT NOT NULL CHECK (type = 'genesis.collection'),
			visibility TEXT NOT NULL CHECK (visibility IN ('organisation', 'public')),
			version INTEGER NOT NULL,
			created_by TEXT NOT NULL,
			created_at INTEGER NOT NULL,
			thread_count INTEGER NOT NULL DEFAULT 0,
			post_count INTEGER NOT NULL DEFAULT 0,
			last_post_at INTEGER
		)`,
		`INSERT INTO place_new SELECT * FROM place`,
		`DROP TABLE place`,
		`ALTER TABLE place_new RENAME TO place`,
		`ALTER TABLE receipt ADD COLUMN action_id TEXT`,
		`ALTER TABLE receipt ADD COLUMN input_hash TEXT`,
		// The retry key: one actor's action id names one result, for ever.
		`CREATE UNIQUE INDEX receipt_action_idx ON receipt (actor, action_id)
		 WHERE action_id IS NOT NULL`
	]
];

export const placeSchemaVersion = migrations.length;

/** The slice of Durable Object storage the place uses. `ctx.storage` satisfies it. */
export interface PlaceStorage {
	readonly sql: {
		exec<T extends Record<string, SqlStorageValue>>(
			query: string,
			...bindings: (string | number | null)[]
		): { toArray(): T[] };
	};
	transactionSync<T>(closure: () => T): T;
}

type PlaceRow = {
	place_id: string;
	slug: string | null;
	title: string;
	description: string;
	visibility: string;
	version: number;
	created_by: string;
	created_at: number;
	thread_count: number;
	post_count: number;
	last_post_at: number | null;
};

type ThreadRow = {
	id: string;
	title: string;
	author: string;
	created_at: number;
	last_post_at: number;
	post_count: number;
	opening_post_id: string;
};

type PostRow = {
	seq: number;
	id: string;
	thread_id: string;
	reply_to: string | null;
	author: string;
	body: string;
	content_hash: string;
	created_at: number;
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
	action_id: string | null;
};

const placeColumns = `place_id, slug, title, description, visibility, version, created_by,
	created_at, thread_count, post_count, last_post_at`;
const threadColumns = 'id, title, author, created_at, last_post_at, post_count, opening_post_id';
const postColumns = 'seq, id, thread_id, reply_to, author, body, content_hash, created_at';
const receiptColumns = `id, actor, verb, target, target_version, result, content_hash, occurred_at,
	cause_id, root_cause_id, depth, witness, signature, action_id`;

function toThread(row: ThreadRow): Thread {
	return {
		threadId: row.id,
		title: row.title,
		author: row.author as ActorKey,
		createdAt: new Date(row.created_at),
		lastPostAt: new Date(row.last_post_at),
		postCount: row.post_count,
		openingPostId: row.opening_post_id
	};
}

function toPost(row: PostRow): Post {
	return {
		postId: row.id,
		threadId: row.thread_id,
		seq: row.seq,
		replyTo: row.reply_to,
		author: row.author as ActorKey,
		body: row.body,
		contentHash: row.content_hash,
		createdAt: new Date(row.created_at)
	};
}

function toReceipt(row: ReceiptRow): PlaceReceipt {
	return {
		id: row.id,
		actor: row.actor,
		verb: row.verb as PlaceReceipt['verb'],
		target: row.target,
		targetVersion: row.target_version,
		result: row.result as PlaceReceipt['result'],
		contentHash: row.content_hash,
		occurredAt: new Date(row.occurred_at),
		causeId: row.cause_id,
		rootCauseId: row.root_cause_id,
		depth: row.depth,
		witness: row.witness as PlaceReceipt['witness'],
		signature: row.signature,
		actionId: row.action_id
	};
}

/** Stamps a platform-witnessed receipt onto a cause chain (or starts one), carrying any action. */
function stampReceipt(
	draft: Pick<PlaceReceipt, 'actor' | 'verb' | 'target' | 'contentHash'>,
	occurredAt: Date,
	cause: PlaceReceipt | null,
	action?: PlaceAction
): PlaceReceipt {
	const id = crypto.randomUUID();
	return {
		id,
		...draft,
		targetVersion: 1,
		result: 'ok',
		occurredAt,
		causeId: cause?.id ?? null,
		rootCauseId: cause?.rootCauseId ?? id,
		depth: cause ? cause.depth + 1 : 0,
		witness: 'platform',
		signature: null,
		actionId: action?.id ?? null
	};
}

async function sha256(value: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
	return `sha256:${[...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

// Cursors are opaque to callers: base64url of a small JSON tuple. Anything that does not decode to
// the expected shape is treated as "no cursor" — a stale or tampered cursor yields the first page,
// never an error.
function encodeCursor(value: unknown): string {
	const bytes = new TextEncoder().encode(JSON.stringify(value));
	return btoa(String.fromCharCode(...bytes))
		.replaceAll('+', '-')
		.replaceAll('/', '_')
		.replace(/=+$/, '');
}

function decodeCursor(cursor: string | null): unknown {
	if (!cursor) return null;
	try {
		const binary = atob(cursor.replaceAll('-', '+').replaceAll('_', '/'));
		return JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0))));
	} catch {
		return null;
	}
}

function threadCursor(cursor: string | null): [number, string] | null {
	const value = decodeCursor(cursor);
	return Array.isArray(value) &&
		value.length === 2 &&
		Number.isSafeInteger(value[0]) &&
		typeof value[1] === 'string'
		? [value[0], value[1]]
		: null;
}

function postCursor(cursor: string | null): number | null {
	const value = decodeCursor(cursor);
	return Number.isSafeInteger(value) ? (value as number) : null;
}

/** Splits a limit+1 fetch into a page and the cursor of its last item. */
function paginate<Row, Item>(
	rows: Row[],
	limit: number,
	map: (row: Row) => Item,
	cursorOf: (row: Row) => unknown
): Page<Item> {
	const more = rows.length > limit;
	const items = more ? rows.slice(0, limit) : rows;
	return {
		items: items.map(map),
		next: more ? encodeCursor(cursorOf(items[items.length - 1])) : null
	};
}

const conflict = { ok: false, reason: 'conflict' } as const;

export class PlaceStore {
	constructor(private readonly storage: PlaceStorage) {}

	/**
	 * Brings the schema up to date. Safe to run on every construction. `through` stops early, so a
	 * test can build a place as an older release left it.
	 */
	migrate(through = migrations.length): void {
		const sql = this.storage.sql;
		sql.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL)');
		const current =
			sql
				.exec<{ value: number }>(`SELECT value FROM meta WHERE key = 'schema_version'`)
				.toArray()[0]?.value ?? 0;

		for (let version = current + 1; version <= through; version++) {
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

	/**
	 * Whether this place was ever opened. Reads only the schema, so asking writes nothing: a name
	 * nobody opened stores nothing (`scale.md` rule 11). A place from before schema versioning has a
	 * `place` table and no `meta` table, so either counts.
	 */
	isBorn(): boolean {
		return (
			this.storage.sql
				.exec<{ name: string }>(
					`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('meta', 'place')
					 LIMIT 1`
				)
				.toArray().length > 0
		);
	}

	async open(opening: PlaceOpening): Promise<OpenResult> {
		const constitution = {
			slug: opening.slug,
			title: opening.title,
			description: opening.description,
			visibility: opening.visibility
		};
		const receipt = stampReceipt(
			{
				actor: opening.actor,
				verb: 'create',
				target: placeAddressOf(opening.placeId),
				contentHash: await sha256(JSON.stringify(constitution))
			},
			opening.at,
			null,
			opening.action
		);

		// Read and write in one transaction: the action check and the place it guards cannot be
		// split by another call arriving while this one awaited its hash.
		return this.storage.transactionSync((): OpenResult => {
			if (opening.action) {
				const prior = this.actionReceipt(opening.actor, opening.action);
				if (prior === 'conflict') return conflict;
				if (prior) return prior.verb === 'create' ? { ok: true, receipt: prior } : conflict;
			}

			const existing = this.placeRow();
			if (existing) {
				if (existing.place_id !== opening.placeId) {
					throw new Error('This home already belongs to another place.');
				}
				// A retried open: answer with the receipt already written, never a second one. The
				// place's `create` is always its first receipt, whatever target it was written with.
				const first = this.storage.sql
					.exec<ReceiptRow>(
						`SELECT ${receiptColumns} FROM receipt WHERE verb = 'create' ORDER BY rowid LIMIT 1`
					)
					.toArray()[0];
				if (first) return { ok: true, receipt: toReceipt(first) };
				throw new Error('This place has a profile but no create receipt.');
			}

			// Both rows or neither: a place with a profile but no create receipt would have no
			// account of how it came to exist.
			this.storage.sql.exec(
				`INSERT INTO place (place_id, slug, title, description, type, visibility, version,
				 created_by, created_at) VALUES (?, ?, ?, ?, 'genesis.collection', ?, 1, ?, ?)`,
				opening.placeId,
				opening.slug,
				opening.title,
				opening.description,
				opening.visibility,
				opening.actor,
				opening.at.getTime()
			);
			this.insertReceipt(receipt, opening.action);
			return { ok: true, receipt };
		});
	}

	profile(): PlaceProfile | null {
		const row = this.placeRow();
		if (!row) return null;
		return {
			placeId: row.place_id,
			slug: row.slug,
			address: placeAddressOf(row.place_id),
			type: 'genesis.collection',
			title: row.title,
			description: row.description,
			visibility: row.visibility as PlaceProfile['visibility'],
			version: row.version,
			createdBy: row.created_by as ActorKey,
			createdAt: new Date(row.created_at),
			threadCount: row.thread_count,
			postCount: row.post_count,
			lastPostAt: row.last_post_at === null ? null : new Date(row.last_post_at)
		};
	}

	threads(cursor: string | null, limit: number): Page<Thread> {
		const size = pageLimit(limit);
		const after = threadCursor(cursor);
		const rows = after
			? this.storage.sql
					.exec<ThreadRow>(
						`SELECT ${threadColumns} FROM thread WHERE (last_post_at, id) < (?, ?)
						 ORDER BY last_post_at DESC, id DESC LIMIT ?`,
						after[0],
						after[1],
						size + 1
					)
					.toArray()
			: this.storage.sql
					.exec<ThreadRow>(
						`SELECT ${threadColumns} FROM thread ORDER BY last_post_at DESC, id DESC LIMIT ?`,
						size + 1
					)
					.toArray();
		return paginate(rows, size, toThread, (row) => [row.last_post_at, row.id]);
	}

	/** `after` (recall R2): only posts past this sequence, the same range a cursor starts. */
	thread(
		threadId: string,
		cursor: string | null,
		limit: number,
		after: number | null = null
	): { thread: Thread; posts: Page<Post> } | null {
		const thread = this.threadRow(threadId);
		if (!thread) return null;
		const size = pageLimit(limit);
		const from = Math.max(postCursor(cursor) ?? 0, Number.isSafeInteger(after) ? after! : 0);
		const rows = this.storage.sql
			.exec<PostRow>(
				`SELECT ${postColumns} FROM post WHERE thread_id = ? AND seq > ? ORDER BY seq LIMIT ?`,
				threadId,
				from,
				size + 1
			)
			.toArray();
		return { thread: toThread(thread), posts: paginate(rows, size, toPost, (row) => row.seq) };
	}

	async startThread(start: ThreadStart): Promise<ThreadStartResult> {
		const place = this.placeRow();
		if (!place) throw new Error('This place has not been opened.');

		const contentHash = await sha256(start.body);
		const created = stampReceipt(
			{
				actor: start.author,
				verb: 'create',
				target: threadTarget(place.place_id, start.threadId),
				contentHash: await sha256(JSON.stringify({ title: start.title }))
			},
			start.at,
			null
		);
		// The action rides on the `post` receipt: one receipt per (actor, action id).
		const posted = stampReceipt(
			{
				actor: start.author,
				verb: 'post',
				target: postTarget(place.place_id, start.postId),
				contentHash
			},
			start.at,
			created,
			start.action
		);
		const at = start.at.getTime();

		return this.storage.transactionSync((): ThreadStartResult => {
			if (start.action) {
				const prior = this.actionReceipt(start.author, start.action);
				if (prior === 'conflict') return conflict;
				if (prior) return this.startedBy(prior) ?? conflict;
			}

			this.storage.sql.exec(
				`INSERT INTO thread (id, title, author, created_at, last_post_at, post_count,
				 opening_post_id) VALUES (?, ?, ?, ?, ?, 1, ?)`,
				start.threadId,
				start.title,
				start.author,
				at,
				at,
				start.postId
			);
			const post = this.insertPost(start.postId, start.threadId, null, start, contentHash);
			this.storage.sql.exec(
				`UPDATE place SET thread_count = thread_count + 1, post_count = post_count + 1,
				 last_post_at = MAX(COALESCE(last_post_at, 0), ?)`,
				at
			);
			this.insertReceipt(created);
			this.insertReceipt(posted, start.action);
			return {
				ok: true,
				thread: {
					threadId: start.threadId,
					title: start.title,
					author: start.author,
					createdAt: start.at,
					lastPostAt: start.at,
					postCount: 1,
					openingPostId: start.postId
				},
				post,
				receipts: [created, posted]
			};
		});
	}

	async reply(reply: Reply): Promise<ReplyResult> {
		const contentHash = await sha256(reply.body);
		const at = reply.at.getTime();

		return this.storage.transactionSync((): ReplyResult => {
			// A committed action is the answer, whatever has happened in the place since.
			if (reply.action) {
				const prior = this.actionReceipt(reply.author, reply.action);
				if (prior === 'conflict') return conflict;
				if (prior) {
					const post = prior.verb === 'post' ? this.postOf(prior) : undefined;
					return post ? { ok: true, post: toPost(post), receipt: prior } : conflict;
				}
			}

			const place = this.placeRow();
			if (!place || !this.threadRow(reply.threadId)) return { ok: false, reason: 'no_thread' };
			if (reply.replyTo !== null) {
				const parent = this.storage.sql
					.exec<{ id: string }>(
						'SELECT id FROM post WHERE id = ? AND thread_id = ?',
						reply.replyTo,
						reply.threadId
					)
					.toArray()[0];
				if (!parent) return { ok: false, reason: 'no_parent' };
			}

			const receipt = stampReceipt(
				{
					actor: reply.author,
					verb: 'post',
					target: postTarget(place.place_id, reply.postId),
					contentHash
				},
				reply.at,
				null,
				reply.action
			);
			const post = this.insertPost(reply.postId, reply.threadId, reply.replyTo, reply, contentHash);
			this.storage.sql.exec(
				`UPDATE thread SET post_count = post_count + 1, last_post_at = MAX(last_post_at, ?)
				 WHERE id = ?`,
				at,
				reply.threadId
			);
			this.storage.sql.exec(
				`UPDATE place SET post_count = post_count + 1,
				 last_post_at = MAX(COALESCE(last_post_at, 0), ?)`,
				at
			);
			this.insertReceipt(receipt, reply.action);
			return { ok: true, post, receipt };
		});
	}

	/** Newest first, in the order the place wrote them. */
	receipts(limit: number): PlaceReceipt[] {
		return this.storage.sql
			.exec<ReceiptRow>(
				`SELECT ${receiptColumns} FROM receipt ORDER BY rowid DESC LIMIT ?`,
				pageLimit(limit)
			)
			.toArray()
			.map(toReceipt);
	}

	/**
	 * The receipt this actor's action was committed with. `conflict` when the id was committed with
	 * another input; undefined when the action is new here.
	 */
	private actionReceipt(
		actor: ActorKey,
		action: PlaceAction
	): PlaceReceipt | 'conflict' | undefined {
		const row = this.storage.sql
			.exec<ReceiptRow & { input_hash: string | null }>(
				`SELECT ${receiptColumns}, input_hash FROM receipt WHERE actor = ? AND action_id = ?`,
				actor,
				action.id
			)
			.toArray()[0];
		if (!row) return undefined;
		return row.input_hash === action.inputHash ? toReceipt(row) : 'conflict';
	}

	/** The thread and post an action's `post` receipt first made, with both of its receipts. */
	private startedBy(posted: PlaceReceipt): ThreadStartResult | undefined {
		if (posted.verb !== 'post' || !posted.causeId) return undefined;
		const post = this.postOf(posted);
		const thread = post && this.threadRow(post.thread_id);
		const created = this.storage.sql
			.exec<ReceiptRow>(`SELECT ${receiptColumns} FROM receipt WHERE id = ?`, posted.causeId)
			.toArray()[0];
		if (!post || !thread || !created || thread.opening_post_id !== post.id) return undefined;
		return {
			ok: true,
			thread: toThread(thread),
			post: toPost(post),
			receipts: [toReceipt(created), posted]
		};
	}

	private postOf(receipt: PlaceReceipt): PostRow | undefined {
		const postId = postIdOf(receipt.target);
		if (!postId) return undefined;
		return this.storage.sql
			.exec<PostRow>(`SELECT ${postColumns} FROM post WHERE id = ?`, postId)
			.toArray()[0];
	}

	private placeRow(): PlaceRow | undefined {
		return this.storage.sql
			.exec<PlaceRow>(`SELECT ${placeColumns} FROM place WHERE singleton = 1`)
			.toArray()[0];
	}

	private threadRow(threadId: string): ThreadRow | undefined {
		return this.storage.sql
			.exec<ThreadRow>(`SELECT ${threadColumns} FROM thread WHERE id = ?`, threadId)
			.toArray()[0];
	}

	private insertPost(
		postId: string,
		threadId: string,
		replyTo: string | null,
		draft: { body: string; author: ActorKey; at: Date },
		contentHash: string
	): Post {
		const row = this.storage.sql
			.exec<PostRow>(
				`INSERT INTO post (id, thread_id, reply_to, author, body, content_hash, created_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING ${postColumns}`,
				postId,
				threadId,
				replyTo,
				draft.author,
				draft.body,
				contentHash,
				draft.at.getTime()
			)
			.toArray()[0];
		return toPost(row);
	}

	private insertReceipt(receipt: PlaceReceipt, action?: PlaceAction): void {
		this.storage.sql.exec(
			`INSERT INTO receipt (${receiptColumns}, input_hash)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
			receipt.signature,
			receipt.actionId,
			action?.inputHash ?? null
		);
	}
}
