import { alwaysHubs, defaultStoredRecallSettings, recallRules } from '../../domain/recall';

// Recall's tables inside one agent's home (features/agents/recall, R1). Home migration 11 in
// `agent-store.ts` runs `recallMigration`; this file is their one description.
//
//   entity     every node the agent knows. Not rebuilt: it gains an integer `id`, given the first
//              time recall names the node (a new node, or one the structural graph first saw), and a
//              partial unique index over the ids given. So the structural graph's first sight of a
//              key still writes 1 row (the turn's rows do not move), and a node recall names writes 2
//              (its row and its id's index entry). `hub` marks a node reachable only by typed
//              predicates; the owner and the agent always are.
//   alias      `(norm, entity)`: a normalised name to every node it names. A model's alias is one
//              row that never merges two nodes.
//   claim      `WITHOUT ROWID`, keyed `(s, p, valid_from, id)`: the key is the forward index, so a
//              claim on a literal writes 1 row and one on a node 2 (`claim_opf_idx`, the reverse hop).
//   mention    a node named by a read pointer (R2). Created now, so R2 needs no migration.
//   read_ptr   "the agent read this thread" (R2). Created now.
//   extraction the record that an item was extracted, only when it produced something: its version,
//              the keys of its claims (`[s, p, valid_from, id]`, so the item view reads each claim by
//              its key), and the nodes it names.
//   day_n      the first item `n` of each day, so a time window becomes an `n` range.
//
// `meta` gains `extracted_through` (written back), `recall_since` (the newest `n` when the home
// gained recall: what is at or before it is the backlog, R2's), `extractor_version`, and
// `extracted_ahead` (ranges written back past the watermark, out of order, until it reaches them).
// `extracted_through` holds JSON `[through, claimId]`: the watermark and the last claim id given
// (ids are monotonic) in one row, so a batch with claims writes one meta row for both.

type Sql = {
	exec<T extends Record<string, SqlStorageValue>>(
		query: string,
		...bindings: (string | number | null)[]
	): { toArray(): T[] };
};

export const recallMeta = {
	extractedThrough: 'extracted_through',
	recallSince: 'recall_since',
	extractorVersion: 'extractor_version',
	extractedAhead: 'extracted_ahead',
	interpretedThrough: 'interpreted_through',
	/** The owner's settings (recall R2): one JSON row, `StoredRecallSettings`. Absent: the defaults. */
	settings: 'recall_settings',
	/** The backlog's hand-on side (recall R2): one JSON row, `Backlog`. Absent: nothing handed. */
	backlog: 'recall_backlog'
} as const;

const setMeta = `INSERT INTO meta (key, value) VALUES (?, ?)
	ON CONFLICT (key) DO UPDATE SET value = excluded.value`;

/** Home migration 11. Run inside the migration's transaction, in order. */
export const recallMigration: readonly (string | ((sql: Sql) => void))[] = [
	`ALTER TABLE entity ADD COLUMN id INTEGER`,
	`ALTER TABLE entity ADD COLUMN hub INTEGER NOT NULL DEFAULT 0`,
	`CREATE UNIQUE INDEX entity_id_idx ON entity (id) WHERE id IS NOT NULL`,
	// The always-hubs and the watermarks are only known now: the owner from the profile (absent in a
	// home born before stage 4 until it is adopted), and the newest item.
	(sql) => {
		const profile = sql
			.exec<{
				agent_id: string;
				born_by: string | null;
			}>(`SELECT agent_id, born_by FROM profile LIMIT 1`)
			.toArray()[0];
		if (profile) {
			const hubs = hubKeys(profile);
			sql.exec(
				`UPDATE entity SET hub = 1 WHERE key IN (${hubs.map(() => '?').join(', ')})`,
				...hubs
			);
		}
		const [{ newest }] = sql
			.exec<{ newest: number }>(`SELECT COALESCE(MAX(n), 0) AS newest FROM item`)
			.toArray();
		// Everything stored before recall is the backlog: never handed on by the alarm (R2 extracts
		// it newest first), and both watermarks start past it, so the first new batch follows on.
		const through = Math.trunc(Number(newest));
		sql.exec(setMeta, recallMeta.interpretedThrough, through);
		sql.exec(setMeta, recallMeta.recallSince, through);
		sql.exec(setMeta, recallMeta.extractedThrough, watermarkValue({ through, claimId: 0 }));
		sql.exec(setMeta, recallMeta.extractorVersion, recallRules.extractorVersion);
		// Batches written back ahead of `extracted_through`, as JSON `[[from, to], ...]` (`meta` is not
		// STRICT, so the value keeps its text). Empty, and written now for the same reason.
		sql.exec(setMeta, recallMeta.extractedAhead, '[]');
	},
	`CREATE TABLE alias (
		norm TEXT NOT NULL,
		entity INTEGER NOT NULL,
		source TEXT NOT NULL,
		src INTEGER,
		PRIMARY KEY (norm, entity)
	) WITHOUT ROWID`,
	`CREATE TABLE claim (
		s INTEGER NOT NULL,
		p TEXT NOT NULL,
		valid_from INTEGER NOT NULL,
		id INTEGER NOT NULL,
		o INTEGER,
		v TEXT,
		valid_to INTEGER,
		superseded_by INTEGER,
		src INTEGER NOT NULL,
		span_start INTEGER NOT NULL,
		span_end INTEGER NOT NULL,
		trust TEXT NOT NULL,
		conf INTEGER NOT NULL,
		PRIMARY KEY (s, p, valid_from, id)
	) WITHOUT ROWID`,
	`CREATE INDEX claim_opf_idx ON claim (o, p, valid_from) WHERE o IS NOT NULL`,
	`CREATE TABLE mention (
		e INTEGER NOT NULL,
		src INTEGER NOT NULL,
		PRIMARY KEY (e, src)
	) WITHOUT ROWID`,
	`CREATE TABLE read_ptr (
		id INTEGER PRIMARY KEY,
		place INTEGER NOT NULL,
		address TEXT NOT NULL,
		version INTEGER NOT NULL,
		from_version INTEGER NOT NULL,
		hash TEXT NOT NULL,
		seen_at INTEGER NOT NULL,
		turn TEXT
	)`,
	`CREATE INDEX read_place_idx ON read_ptr (place)`,
	`CREATE TABLE extraction (
		n INTEGER PRIMARY KEY,
		version INTEGER NOT NULL,
		claims TEXT,
		nodes TEXT
	)`,
	`CREATE TABLE day_n (day INTEGER PRIMARY KEY, n INTEGER NOT NULL)`
];

/**
 * Home migration 12 (recall R2). Two nullable columns: no row is rewritten, no index is added, so no
 * write moves.
 *
 * - `action.cites` (decisions 7 and 8): the reads an action's turn used, JSON `CitedRead[]`,
 *   written in `propose`'s insert (0 extra rows).
 * - `entity.label_by` (rule 5d): who wrote the words a node's label came from, `<trust> <author>`
 *   of the item that gave it, written with the label (0 extra rows). A recall answer quotes a label
 *   inline only when they are an owner's or the agent's own (`quoteOf`); a label with none (from
 *   before this migration) is someone else's, a content piece.
 * - `read_ptr.meta`: the forum's label and the pointer's topics (`[id, key]` pairs), JSON, written in
 *   its insert (0 extra rows). `mention` is keyed `(e, src)`, so a pointer's own topics could only
 *   be read back by scanning it; and a `reads` or `cause` answer names forums and topics by key, so
 *   with them here a pointer answers from its own row, with no node read (tier 1's ≤ 10 rows read).
 */
export const recallMigration12: readonly string[] = [
	`ALTER TABLE action ADD COLUMN cites TEXT`,
	`ALTER TABLE entity ADD COLUMN label_by TEXT`,
	`ALTER TABLE read_ptr ADD COLUMN meta TEXT`,
	// The settings and the backlog's rows, as their defaults: written once here, so changing a
	// setting and handing a backlog batch on update one row each, never insert it with its key.
	`INSERT INTO meta (key, value) VALUES ('recall_settings', '${JSON.stringify(defaultStoredRecallSettings)}')
	 ON CONFLICT (key) DO NOTHING`,
	`INSERT INTO meta (key, value) VALUES ('recall_backlog', '{}')
	 ON CONFLICT (key) DO NOTHING`
];

/** The home's always-hubs from its profile row: the owner who birthed it (when known), and itself. */
export function hubKeys(profile: { agent_id: string; born_by: string | null }): string[] {
	return [
		...alwaysHubs({
			agentId: profile.agent_id,
			ownerKeys: profile.born_by ? [profile.born_by] : []
		})
	];
}

/** A node as recall reads it. `id` is null until recall first names it. */
export type NodeRow = {
	id: number | null;
	key: string;
	kind: string;
	label: string | null;
	hub: number;
	/** Home migration 12: `<trust> <author>` of the item the label came from; null when unknown. */
	label_by: string | null;
};

/** The columns of a `NodeRow`, the kind cut from the key (`person` for `person:bob@example.com`). */
export const nodeColumns = `id, key, substr(key, 1, instr(key, ':') - 1) AS kind, label, hub, label_by`;

/** `entity.label_by` for words an item's author wrote, with the item's trust. */
export const labelByOf = (item: { trust: string; author: string }) =>
	`${item.trust} ${item.author}`;

export type ClaimRow = {
	s: number;
	p: string;
	valid_from: number;
	id: number;
	o: number | null;
	v: string | null;
	valid_to: number | null;
	superseded_by: number | null;
	src: number;
	span_start: number;
	span_end: number;
	trust: string;
	conf: number;
};

export const claimColumns = `s, p, valid_from, id, o, v, valid_to, superseded_by, src, span_start,
	span_end, trust, conf`;

/** A claim's key, as the extraction record keeps it: the item view reads each claim by it. */
export type ClaimKey = readonly [s: number, p: string, validFrom: number, id: number];

export type ExtractionRow = {
	version: number;
	claims: string | null;
	nodes: string | null;
};

/**
 * `extracted_through`: how far extraction has written back, and the last claim id given. Since
 * recall R2 it also holds the backlog's write-back side, so a history batch written back writes this
 * one row, as a new batch does (plan, "Owner settings and the backlog": 2 fixed rows a batch):
 * `back`, the lowest `n` written back going down (null before any: `recall_since + 1`), and `done`,
 * the backlog items written back that the policy extracts.
 */
export interface Watermark {
	readonly through: number;
	readonly claimId: number;
	readonly back?: number | null;
	readonly done?: number;
}

/**
 * Reads the stored watermark: JSON `[through, claimId]` or `[through, claimId, back, done]`, or a
 * bare number (nothing else wrote it).
 */
export function watermarkOf(value: unknown): Watermark {
	if (typeof value === 'number') return { through: value, claimId: 0 };
	if (typeof value === 'string') {
		try {
			const list = JSON.parse(value) as unknown;
			if (Array.isArray(list) && list.length === 2 && list.every(Number.isSafeInteger)) {
				return { through: list[0], claimId: list[1] };
			}
			if (
				Array.isArray(list) &&
				list.length === 4 &&
				Number.isSafeInteger(list[0]) &&
				Number.isSafeInteger(list[1]) &&
				(list[2] === null || Number.isSafeInteger(list[2])) &&
				Number.isSafeInteger(list[3])
			) {
				return { through: list[0], claimId: list[1], back: list[2], done: list[3] };
			}
		} catch {
			// fall through: nothing readable is nothing written back
		}
	}
	return { through: 0, claimId: 0 };
}

/** As stored: the R1 pair until the backlog has written something back. */
export const watermarkValue = (mark: Watermark) =>
	JSON.stringify(
		(mark.back ?? null) === null && !mark.done
			? [mark.through, mark.claimId]
			: [mark.through, mark.claimId, mark.back ?? null, mark.done ?? 0]
	);

/** Whether two watermarks are the same row. */
export const sameWatermark = (a: Watermark, b: Watermark) =>
	watermarkValue(a) === watermarkValue(b);

/**
 * The backlog's hand-on side (recall R2, decision 14), one `meta` row (`recall_backlog`), written
 * when a gap or history batch is handed on, refused, or counted. Its write-back side is in the
 * watermark row.
 */
export interface Backlog {
	/** The lowest `n` handed on going down; null before any. A history batch is out while it is below `back`. */
	readonly handed: number | null;
	/** When it was handed on (epoch ms); null when none is out. One out a day longer is taken as lost. */
	readonly handedAt: number | null;
	/** The gap batch out, `[from, to, handedAt]`; it is done once the watermark or `extracted_ahead` covers it. */
	readonly gap: readonly [number, number, number] | null;
	/** The UTC day gaps were last re-handed, and the lowest `n` handed that day: each once a day. */
	readonly gapDay: number | null;
	readonly gapBelow: number | null;
	/** No backlog batch is handed on before this (epoch ms): the next UTC day after a refusal. */
	readonly pausedUntil: number | null;
	/** With a `no_key` pause: the settings' `updatedAt` then. A settings change ends the pause. */
	readonly pausedSettings: number | null;
	/** Backlog items the policy extracts, counted down from `recall_since`; null until counting starts. */
	readonly items: number | null;
	/** The lowest `n` counted so far (counting goes down, a page at a time); 0 when done. */
	readonly counted: number | null;
}

export const emptyBacklog: Backlog = {
	handed: null,
	handedAt: null,
	gap: null,
	gapDay: null,
	gapBelow: null,
	pausedUntil: null,
	pausedSettings: null,
	items: null,
	counted: null
};

const intOrNull = (value: unknown) => (Number.isSafeInteger(value) ? (value as number) : null);

export function backlogOf(value: unknown): Backlog {
	if (typeof value !== 'string') return emptyBacklog;
	let raw: unknown;
	try {
		raw = JSON.parse(value);
	} catch {
		return emptyBacklog;
	}
	if (typeof raw !== 'object' || raw === null) return emptyBacklog;
	const stored = raw as Record<string, unknown>;
	const gap =
		Array.isArray(stored.gap) && stored.gap.length === 3 && stored.gap.every(Number.isSafeInteger)
			? (stored.gap as [number, number, number])
			: null;
	return {
		handed: intOrNull(stored.handed),
		handedAt: intOrNull(stored.handedAt),
		gap,
		gapDay: intOrNull(stored.gapDay),
		gapBelow: intOrNull(stored.gapBelow),
		pausedUntil: intOrNull(stored.pausedUntil),
		pausedSettings: intOrNull(stored.pausedSettings),
		items: intOrNull(stored.items),
		counted: intOrNull(stored.counted)
	};
}

/** Midnight UTC's day number: the key of `day_n`. */
export const dayOf = (ms: number) => Math.floor(ms / 86_400_000);
