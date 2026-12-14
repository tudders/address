import { alwaysHubs, recallRules } from '../../domain/recall';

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
	interpretedThrough: 'interpreted_through'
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
};

/** The columns of a `NodeRow`, the kind cut from the key (`person` for `person:bob@example.com`). */
export const nodeColumns = `id, key, substr(key, 1, instr(key, ':') - 1) AS kind, label, hub`;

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

/** `extracted_through`: how far extraction has written back, and the last claim id given. */
export interface Watermark {
	readonly through: number;
	readonly claimId: number;
}

/** Reads the stored watermark: JSON `[through, claimId]`, or a bare number (nothing else wrote it). */
export function watermarkOf(value: unknown): Watermark {
	if (typeof value === 'number') return { through: value, claimId: 0 };
	if (typeof value === 'string') {
		try {
			const pair = JSON.parse(value) as unknown;
			if (Array.isArray(pair) && pair.length === 2 && pair.every(Number.isSafeInteger)) {
				return { through: pair[0], claimId: pair[1] };
			}
		} catch {
			// fall through: nothing readable is nothing written back
		}
	}
	return { through: 0, claimId: 0 };
}

export const watermarkValue = (mark: Watermark) => JSON.stringify([mark.through, mark.claimId]);

/** Midnight UTC's day number: the key of `day_n`. */
export const dayOf = (ms: number) => Math.floor(ms / 86_400_000);
