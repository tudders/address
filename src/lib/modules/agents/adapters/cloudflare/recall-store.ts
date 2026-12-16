import { normaliseEmail, type Channel, type Trust } from '../../domain/item';
import {
	advanceWatermark,
	extractionPolicy,
	isAlwaysHub,
	isNodeKey,
	itemExtractionOf,
	normaliseAlias,
	recallRules,
	storedRecallSettingsOf,
	type Claim,
	type ClaimDraft,
	type ClaimView,
	type ExtractableItem,
	type ExtractionBatch,
	type ExtractionSubject,
	type ExtractionWrite,
	type ItemExtraction,
	type NodeDraft,
	type NodeView,
	type StoredRecallSettings,
	type Window
} from '../../domain/recall';
import type { ExtractPointer, RecordedExtraction } from '../../ports/extract-homes';
import {
	backlogOf,
	claimColumns,
	labelByOf,
	sameWatermark,
	type Backlog,
	dayOf,
	hubKeys,
	nodeColumns,
	recallMeta,
	type ClaimKey,
	type ClaimRow,
	type ExtractionRow,
	type NodeRow,
	type Watermark,
	watermarkOf,
	watermarkValue
} from './recall-schema';

// Recall's SQL inside one agent's home (features/agents/recall, R1): the extraction consumer's one
// read and one write, the item view's extraction, and the read methods R2's tools will wrap. Every
// read is bounded by a key prefix and, where a hop could still be large, `LIMIT cap + 1`, so a
// reached cap says `truncated` and never returns a silent subset. `AgentStore` owns the statement
// counter and the transaction; this class only writes SQL through them.

type SqlValue = string | number | null;
type Sql = {
	exec<T extends Record<string, SqlStorageValue>>(
		query: string,
		...bindings: SqlValue[]
	): { toArray(): T[] };
};

export interface RecallHost {
	readonly sql: Sql;
	transaction<T>(closure: () => T): T;
	/** Rows written through the store so far: a write's cost is the difference. */
	written(): number;
	profile():
		| {
				agent_id: string;
				name: string;
				born_by: string | null;
				organization_id: string | null;
				jurisdiction: string | null;
		  }
		| undefined;
	meta(key: string): number;
	/** Rows read through the store so far (the platform's `rowsRead`): a read's cost is the difference. */
	read(): number;
	/** A `meta` value as stored: a number, or text (`meta` is not STRICT). */
	raw(key: string): SqlStorageValue | undefined;
	setRaw(key: string, value: string | number): void;
}

/** A page of a recall hop: at most the cap, and whether there was more. */
export interface RecallPage<T> {
	readonly items: readonly T[];
	readonly truncated: boolean;
}

export type RecallNode = NodeView & {
	readonly hub: boolean;
	/** Who wrote the label's words (`entity.label_by`, home migration 12); null when unknown. */
	readonly labelBy: string | null;
};

/** An item past `extracted_through` that matched a `tail` search. */
export interface TailItem {
	readonly n: number;
	readonly id: string;
	readonly channel: Channel;
	readonly author: string;
	readonly trust: Trust;
	readonly subject: string | null;
	readonly body: string;
	readonly receivedAt: Date;
}

export interface Tail extends RecallPage<TailItem> {
	/** How far extraction has got: what the answer's `asOf` reads. */
	readonly extractedThrough: number;
	/** The newest item: `newest - extractedThrough` is the lag in items. */
	readonly newest: number;
}

/** A window as an `n` range, `[from, to)`; `to` null is "up to the newest item". */
export interface DayBounds {
	readonly from: number;
	readonly to: number | null;
}

/** What the backlog hands on next (`backlogStep`). `count`: history's items are still being counted. */
export type BacklogStep =
	| {
			readonly kind: 'gap' | 'history';
			readonly from: number;
			readonly to: number;
			readonly count: boolean;
	  }
	| { readonly kind: 'none'; readonly due: number | null; readonly count: boolean };

/** A backlog batch out longer than this is taken as lost (its Queue message died), and handed again. */
const backlogOutMaxMs = 86_400_000;
/** A gap is re-handed only once its newest item has waited this long: never a batch still in flight. */
const gapWaitMs = 60 * 60_000;

/** What the policy reads of an item row: its trust, the action it reports, its channel, its `n`. */
export function subjectOf(row: {
	readonly n: number;
	readonly trust: string;
	readonly channel: string;
	readonly meta: string | null;
}): ExtractionSubject {
	return {
		trust: row.trust as Trust,
		actionId: actionIdOf(row.meta),
		channel: row.channel as Channel,
		n: row.n
	};
}

/** Names a batch looks up at most, one `alias` or key read each. */
const candidateNamesMax = 60;
/** Nodes one name may resolve to in a batch's candidates. */
const candidatesPerName = 8;

const courseCode = /\b[A-Z]{4}\d{4}\b/g;
const emailPattern = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const keyPattern = /\b(?:place|agent):[A-Za-z0-9-]{1,64}\b/g;

/** The action an item reports, stamped in its `meta` by `complete` (R1): what the policy reads. */
export function actionIdOf(meta: string | Record<string, unknown> | null): string | null {
	let value: unknown = meta;
	if (typeof meta === 'string') {
		try {
			value = JSON.parse(meta);
		} catch {
			return null;
		}
	}
	const actionId =
		value && typeof value === 'object' ? (value as Record<string, unknown>).actionId : null;
	return typeof actionId === 'string' ? actionId : null;
}

/**
 * A node as recall shows it. A node only the structural graph has seen (an author, a thread) has no
 * id until recall first names it: its id reads 0, and no claim can be about it yet.
 */
const toNodeView = (row: NodeRow): NodeView => ({
	id: row.id ?? 0,
	key: row.key,
	kind: row.kind,
	label: row.label
});

const toRecallNode = (row: NodeRow, hubs: readonly string[]): RecallNode => ({
	...toNodeView(row),
	hub: row.hub === 1 || isAlwaysHub(row.key, hubs),
	labelBy: row.label_by ?? null
});

function toClaim(row: ClaimRow): Claim {
	return {
		id: row.id,
		subject: row.s,
		predicate: row.p,
		object: row.o,
		value: row.v,
		validFrom: row.valid_from,
		validTo: row.valid_to,
		supersededBy: row.superseded_by,
		source: row.src,
		span: { start: row.span_start, end: row.span_end },
		trust: row.trust as Trust,
		confidence: row.conf
	};
}

function page<T>(rows: T[], cap: number): RecallPage<T> {
	return { items: rows.slice(0, cap), truncated: rows.length > cap };
}

function json<T>(text: string | null, fallback: T): T {
	if (!text) return fallback;
	try {
		return JSON.parse(text) as T;
	} catch {
		return fallback;
	}
}

/** The id part of a key, normalised: `comp2041` for `course:comp2041`. An alias equal to it is exact. */
const exactOf = (key: string) => normaliseAlias(key.slice(key.indexOf(':') + 1));

const isInterval = (predicate: string) => recallRules.intervalPredicates.includes(predicate);

/**
 * Whether a claim ends the very fact it supersedes: an interval (an enrolment) with an end, naming
 * the same subject, predicate, and object. "I dropped COMP3311 today" is one. A point fact (a due
 * date) always has an end equal to its start, so it never ends anything: an extension moves it.
 */
function endsSameFact(claim: ClaimDraft): boolean {
	const old = claim.supersedes;
	return (
		old !== null &&
		isInterval(claim.predicate) &&
		claim.validTo !== null &&
		old.subject === claim.subject &&
		old.predicate === claim.predicate &&
		old.object === claim.object
	);
}

/**
 * The claim as stored. One that ends the fact it supersedes keeps that fact's start: the item that
 * ends an enrolment rarely says when it began, so its own `from` is the day it was written, and
 * stored as given the current claim would say "enrolled from the drop to the drop".
 */
function endsFrom(claim: ClaimDraft, replacedFrom: number | null): ClaimDraft {
	if (replacedFrom === null || !endsSameFact(claim)) return claim;
	if (replacedFrom >= claim.validFrom || replacedFrom > claim.validTo!) return claim;
	return { ...claim, validFrom: replacedFrom };
}

const likeOf = (term: string) => `%${term.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;

/**
 * When the items past `interpreted_through` (oldest first, at most a batch) are due to be handed
 * on, epoch ms: at once (0) for a full batch or no delay, otherwise once the oldest has waited
 * `delayMs`.
 */
export function handOnDue(
	items: readonly { readonly receivedAt: Date }[],
	delayMs: number
): number {
	if (items.length >= recallRules.batch || delayMs <= 0) return 0;
	return items[0].receivedAt.getTime() + delayMs;
}

/** Ranges `extracted_ahead` holds at most. Past it the oldest is dropped (and logged). */
export const aheadMax = 64;

/** Adds a range to a sorted, disjoint list, merging what it touches; past the cap the oldest goes. */
export function remember(
	list: readonly [number, number][],
	range: [number, number]
): [number, number][] {
	const merged: [number, number][] = [];
	let [from, to] = range;
	for (const [start, end] of list) {
		if (end + 1 < from || start > to + 1) merged.push([start, end]);
		else [from, to] = [Math.min(from, start), Math.max(to, end)];
	}
	merged.push([from, to]);
	merged.sort((a, b) => a[0] - b[0]);
	while (merged.length > aheadMax) {
		const [dropped] = merged.splice(0, 1);
		console.warn('recall: extracted_ahead is full; dropped the oldest range', dropped);
	}
	return merged;
}

export class RecallStore {
	/**
	 * `extracted_through` as last read or written (recall R2: every answer's header reads it). The
	 * home is single-threaded and this store is its only writer, so it is kept, and dropped
	 * (`forget`) on every other write.
	 */
	private mark: Watermark | null = null;
	/** The owner's settings as last read or written, kept the same way. */
	private kept: StoredRecallSettings | null = null;

	constructor(private readonly host: RecallHost) {}

	private get sql(): Sql {
		return this.host.sql;
	}

	private hubs(): string[] {
		const profile = this.host.profile();
		return profile ? hubKeys(profile) : [];
	}

	// --- the consumer's read --------------------------------------------------------------------

	/**
	 * The extractable items in `[from, to]` (by the policy: instruction, or an action's item), with
	 * candidate nodes for the names in them and the always-hubs. Read-only. One rowid range for the
	 * items, one edge prefix read per item for what it already mentions, and one `alias` or key read
	 * per name, at most `candidateNamesMax`. Null when the home has no owner yet.
	 */
	extractionBatch(pointer: ExtractPointer): ExtractionBatch | null {
		const profile = this.host.profile();
		if (!profile?.organization_id) return null;
		const hubs = hubKeys(profile);
		// A batch already written back costs no model call: a range wholly at or before the watermark,
		// or inside a range written back ahead of it, at the home's version, is read as empty; and an
		// item recorded at this version or a later one is left out (one point read each).
		const mark = this.watermark();
		const caughtUp =
			pointer.version <= (this.host.meta(recallMeta.extractorVersion) || 1) &&
			(pointer.range === 'history'
				? pointer.from >= this.back(mark)
				: pointer.to <= mark.through ||
					this.ahead().some(([from, to]) => from <= pointer.from && pointer.to <= to));
		const settings = this.settings();
		const span = caughtUp
			? 0
			: Math.max(0, Math.min(pointer.to - pointer.from + 1, recallRules.degreeCap));
		const rows = this.sql
			.exec<{
				n: number;
				id: string;
				channel: string;
				author: string;
				trust: string;
				body: string;
				meta: string | null;
				received_at: number;
			}>(
				`SELECT n, id, channel, author, trust, body, meta, received_at FROM item
				 WHERE n >= ? AND n <= ? ORDER BY n LIMIT ?`,
				pointer.from,
				pointer.to,
				span
			)
			.toArray();
		const items: ExtractableItem[] = rows
			.filter(
				(row) =>
					extractionPolicy(subjectOf(row), settings).extract &&
					!this.recordedAt(row.n, pointer.version)
			)
			.map((row) => ({
				n: row.n,
				id: row.id,
				body: row.body,
				trust: row.trust as Trust,
				channel: row.channel as Channel,
				receivedAt: new Date(row.received_at)
			}));

		// Names: exact identifiers in the text (course codes by alias; emails, places, and agents by
		// key), and the keys the item already names (its author and its `mentions` edges).
		const names = new Map<string, 'alias' | 'key'>();
		const add = (name: string, by: 'alias' | 'key') => {
			if (!name || names.has(name) || names.size >= candidateNamesMax) return;
			if (by === 'key' && isAlwaysHub(name, hubs)) return;
			names.set(name, by);
		};
		for (const item of items) {
			const row = rows.find((each) => each.n === item.n)!;
			add(row.author, 'key');
			for (const match of item.body.matchAll(courseCode)) add(normaliseAlias(match[0]), 'alias');
			for (const match of item.body.matchAll(emailPattern)) {
				const email = normaliseEmail(match[0]);
				if (email) add(`person:${email}`, 'key');
			}
			for (const match of item.body.matchAll(keyPattern)) add(match[0], 'key');
			const mentioned = this.sql
				.exec<{ to_key: string }>(
					`SELECT to_key FROM edge WHERE from_key = ? AND kind = 'mentions' LIMIT ?`,
					`item:${item.id}`,
					candidatesPerName
				)
				.toArray();
			for (const edge of mentioned) add(edge.to_key, 'key');
		}
		const candidates: { alias: string; nodes: NodeView[] }[] = [];
		for (const [name, by] of names) {
			const byKey = by === 'key' ? this.nodeByKey(name) : undefined;
			const nodes =
				by === 'key'
					? byKey
						? [toNodeView(byKey)]
						: []
					: this.aliasNodes(name, candidatesPerName).map(toNodeView);
			if (nodes.length > 0) candidates.push({ alias: name, nodes });
		}

		return {
			agentId: profile.agent_id,
			agent: {
				organizationId: profile.organization_id,
				name: profile.name,
				jurisdiction: profile.jurisdiction
			},
			from: pointer.from,
			to: pointer.to,
			version: pointer.version,
			items,
			candidates,
			hubs
		};
	}

	/** Whether an item has an extraction record at `version` or a later one: a point read. */
	private recordedAt(n: number, version: number): boolean {
		const row = this.sql
			.exec<{ version: number }>(`SELECT version FROM extraction WHERE n = ?`, n)
			.toArray()[0];
		return row !== undefined && row.version >= version;
	}

	private nodeByKey(key: string): NodeRow | undefined {
		return this.sql
			.exec<NodeRow>(`SELECT ${nodeColumns} FROM entity WHERE key = ?`, key)
			.toArray()[0];
	}

	private aliasNodes(norm: string, limit: number): NodeRow[] {
		return this.sql
			.exec<NodeRow>(
				`SELECT e.id, e.key, substr(e.key, 1, instr(e.key, ':') - 1) AS kind, e.label, e.hub,
					e.label_by
				 FROM alias a JOIN entity e ON e.id = a.entity
				 WHERE a.norm = ? ORDER BY a.entity LIMIT ?`,
				norm,
				limit
			)
			.toArray();
	}

	// --- the consumer's write -------------------------------------------------------------------

	/**
	 * Writes a validated batch back in one transaction: per item with facts, its new nodes and their
	 * aliases, its claims (each superseding the current claim it names), and its extraction record;
	 * then the batch's day marks and `extracted_through` by the contiguous rule. Idempotent by
	 * `(n, version)`: an item with a record at this version or a later one is skipped, so a batch
	 * delivered twice writes nothing. Touches no `item` row, so no chat row gets a new `seq` and
	 * nothing is published. Null when the home was never born.
	 */
	recordExtraction(write: ExtractionWrite): RecordedExtraction | null {
		const profile = this.host.profile();
		if (!profile) return null;
		const hubs = hubKeys(profile);
		return this.host.transaction(() => {
			const start = this.host.written();
			const mark = this.watermark();
			const before = mark.through;
			let claimId = mark.claimId;
			const counts = { items: 0, claims: 0, nodes: 0, supersessions: 0, skipped: 0 };
			let nodeId = 0;
			const allocate = () => {
				if (nodeId === 0) {
					// The newest id given, once per batch: the end of `entity_id_idx`.
					const [{ id }] = this.sql
						.exec<{ id: number }>(
							`SELECT COALESCE(MAX(id), 0) AS id FROM entity WHERE id IS NOT NULL`
						)
						.toArray();
					nodeId = Number(id);
				}
				return ++nodeId;
			};
			const range = this.itemTimes(write.from, write.to);
			const received = new Map(range.map((row) => [row.n, row.received_at]));
			const labelBy = new Map(range.map((row) => [row.n, labelByOf(row)]));

			for (const item of write.items) {
				if (item.found !== 'facts') continue;
				const at = received.get(item.n);
				if (at === undefined) continue; // not an item in the range: never written
				if (this.recordedAt(item.n, write.version)) {
					counts.skipped++;
					continue;
				}

				const ids = new Map<string, number>();
				const idOf = (key: string, draft: NodeDraft | null): number => {
					const known = ids.get(key);
					if (known !== undefined && !draft) return known;
					const { id, created } = this.node(
						key,
						draft,
						item.n,
						at,
						hubs,
						allocate,
						labelBy.get(item.n) ?? null
					);
					if (created) counts.nodes++;
					ids.set(key, id);
					return id;
				};
				const named = new Set<number>();
				for (const node of item.nodes) {
					const id = idOf(node.key, node);
					if (!isAlwaysHub(node.key, hubs)) named.add(id);
				}
				const keys: ClaimKey[] = [];
				for (const claim of item.claims) {
					const s = idOf(claim.subject, null);
					const o = claim.object === null ? null : idOf(claim.object, null);
					for (const [key, id] of [
						[claim.subject, s],
						[claim.object, o]
					] as const) {
						if (key !== null && id !== null && !isAlwaysHub(key, hubs)) named.add(id);
					}
					const id = ++claimId;
					const replaced = this.supersede(claim, id);
					if (replaced.closed > 0) counts.supersessions++;
					const stored = endsFrom(claim, replaced.from);
					this.insertClaim(stored, { id, s, o, src: item.n, trust: item.trust });
					keys.push([s, stored.predicate, stored.validFrom, id]);
					counts.claims++;
				}
				this.sql.exec(
					`INSERT INTO extraction (n, version, claims, nodes) VALUES (?, ?, ?, ?)
					 ON CONFLICT (n) DO UPDATE SET version = excluded.version, claims = excluded.claims,
						nodes = excluded.nodes`,
					item.n,
					write.version,
					JSON.stringify(keys),
					JSON.stringify([...named])
				);
				counts.items++;
			}
			const passed = this.passed(range, write, before);
			const extractedThrough = passed.after;
			// A history batch (at or before `recall_since`) moves the backlog's side of this row instead.
			const isHistory = write.to <= this.recallSince();
			const history = isHistory ? this.historyWritten(mark, write) : {};
			const covered = isHistory ? write.from >= this.back(mark) : passed.covered;
			// The watermark and the claim counter are one row: a batch writes it once, or not at all.
			this.setWatermark(mark, { ...history, through: extractedThrough, claimId });
			const rowsWritten = this.host.written() - start;
			return {
				items: counts.items,
				claims: counts.claims,
				nodes: counts.nodes,
				supersessions: counts.supersessions,
				rowsWritten,
				extractedThrough,
				duplicate: counts.items === 0 && (counts.skipped > 0 || covered)
			};
		});
	}

	/**
	 * A handed-on range with nothing to extract (R1: only `self` and `content` items): its day marks,
	 * then `extracted_through` by the contiguous rule, as a written-back batch would. Must run inside
	 * the caller's transaction.
	 */
	passWithout(range: { readonly from: number; readonly to: number }): number {
		const mark = this.watermark();
		const { after } = this.passed(this.itemTimes(range.from, range.to), range, mark.through);
		this.setWatermark(mark, { ...mark, through: after });
		return after;
	}

	/** `extracted_through` and the last claim id given, held in one `meta` row. */
	watermark(): Watermark {
		this.mark ??= watermarkOf(this.host.raw(recallMeta.extractedThrough));
		return this.mark;
	}

	/**
	 * Drops the watermark kept in memory: the home calls it whenever `extracted_through` is written
	 * by anything but `setWatermark` (a migration, a test's fixture), and when a transaction throws.
	 */
	forget(): void {
		this.mark = null;
		this.kept = null;
	}

	// --- the owner's settings and the backlog (recall R2) ---------------------------------------

	/** The owner's settings: one `meta` point read. The defaults (R1) when none were ever written. */
	settings(): StoredRecallSettings {
		this.kept ??= storedRecallSettingsOf(this.host.raw(recallMeta.settings));
		return this.kept;
	}

	/** Writes the settings (1 row: migration 12 wrote the defaults, so this is an update). */
	setSettings(settings: StoredRecallSettings): void {
		this.host.setRaw(recallMeta.settings, JSON.stringify(settings));
		this.kept = settings;
	}

	/** The newest `n` when the home gained recall: what is at or before it is the backlog. */
	recallSince(): number {
		return this.host.meta(recallMeta.recallSince);
	}

	/** The lowest `n` the backlog has written back going down; `recall_since + 1` before any. */
	back(mark: Watermark = this.watermark()): number {
		return mark.back ?? this.recallSince() + 1;
	}

	backlog(): Backlog {
		return backlogOf(this.host.raw(recallMeta.backlog));
	}

	private setBacklog(backlog: Backlog): void {
		this.host.setRaw(recallMeta.backlog, JSON.stringify(backlog));
	}

	/**
	 * Where a history batch written back moves the backlog's side of the watermark row: down to its
	 * `from`, counting its extractable items, when it is the batch just below what was written back.
	 * A redelivery, or a batch from before a re-hand, moves nothing.
	 */
	private historyWritten(
		mark: Watermark,
		write: ExtractionWrite
	): Pick<Watermark, 'back' | 'done'> {
		if (write.to !== this.back(mark) - 1 || write.from > write.to) {
			return { back: mark.back, done: mark.done };
		}
		return { back: write.from, done: (mark.done ?? 0) + write.items.length };
	}

	/**
	 * What the backlog hands on next (decision 14), read-only: a gap (a stalled range past
	 * `recall_since`, newest first, once a day each), else, with history on and not paused, the
	 * batch just below what was written back. `none` says when to look again: the earliest of a
	 * pause's end and a gap's turn, or null (a write-back or a settings change wakes it). Never a
	 * second batch while one is out. `count`: history is on and its items are not counted yet.
	 */
	backlogStep(now: number): BacklogStep {
		const settings = this.settings();
		if (!settings.on) return { kind: 'none', due: null, count: false };
		const mark = this.watermark();
		const backlog = this.backlog();
		const count = settings.history && (backlog.counted === null || backlog.counted > 0);
		const historyOut =
			backlog.handed !== null &&
			backlog.handedAt !== null &&
			backlog.handed < this.back(mark) &&
			now - backlog.handedAt < backlogOutMaxMs;
		const gapOut =
			backlog.gap !== null &&
			now - backlog.gap[2] < backlogOutMaxMs &&
			!this.covers(mark, backlog.gap[0], backlog.gap[1]);
		if (historyOut || gapOut) return { kind: 'none', due: null, count };

		const gap = this.nextGap(mark, backlog, now);
		if (gap && 'from' in gap) return { kind: 'gap', from: gap.from, to: gap.to, count };
		const paused =
			backlog.pausedUntil !== null &&
			now < backlog.pausedUntil &&
			(backlog.pausedSettings === null || backlog.pausedSettings === (settings.updatedAt ?? 0));
		const back = this.back(mark);
		if (settings.history && !paused && back > 1) {
			return {
				kind: 'history',
				from: Math.max(1, back - recallRules.batch),
				to: back - 1,
				count
			};
		}
		const dues = [
			gap?.due ?? null,
			settings.history && paused && back > 1 ? backlog.pausedUntil : null
		].filter((due): due is number => due !== null);
		return { kind: 'none', due: dues.length > 0 ? Math.min(...dues) : null, count };
	}

	/** Whether `[from, to]` is written back: at or before the watermark, or inside a range ahead of it. */
	private covers(mark: Watermark, from: number, to: number): boolean {
		return to <= mark.through || this.ahead().some(([start, end]) => start <= from && to <= end);
	}

	/**
	 * The newest stalled range not yet re-handed today: a gap before a range `extracted_ahead` holds
	 * (a batch refused or failed, then later batches written back past it), cut to the newest
	 * `recallRules.batch` items. Only once its newest item has waited `gapWaitMs`, so a batch still in
	 * flight is never handed twice. None today: when tomorrow begins.
	 */
	private nextGap(
		mark: Watermark,
		backlog: Backlog,
		now: number
	): { from: number; to: number } | { due: number } | null {
		const ahead = this.ahead();
		if (ahead.length === 0) return null;
		const today = dayOf(now);
		const below =
			backlog.gapDay === today ? (backlog.gapBelow ?? Infinity) : Number.POSITIVE_INFINITY;
		const gaps: [number, number][] = [];
		let previous = mark.through;
		for (const [from, to] of ahead) {
			if (from > previous + 1) gaps.push([previous + 1, from - 1]);
			previous = Math.max(previous, to);
		}
		for (const [from, to] of gaps.reverse()) {
			const top = Math.min(to, below - 1);
			if (top < from) continue;
			const newest = this.sql
				.exec<{ received_at: number }>(`SELECT received_at FROM item WHERE n = ?`, top)
				.toArray()[0];
			const waited = newest ? newest.received_at + gapWaitMs : 0;
			if (waited > now) return { due: waited };
			return { from: Math.max(from, top - recallRules.batch + 1), to: top };
		}
		return gaps.length > 0 ? { due: (today + 1) * 86_400_000 } : null;
	}

	/** Records the batch the alarm just handed on (1 row): it is out until written back or refused. */
	backlogHanded(step: { kind: 'gap' | 'history'; from: number; to: number }, now: number): void {
		const backlog = this.backlog();
		this.setBacklog(
			step.kind === 'history'
				? { ...backlog, handed: step.from, handedAt: now }
				: {
						...backlog,
						gap: [step.from, step.to, now],
						gapDay: dayOf(now),
						gapBelow: step.from
					}
		);
	}

	/**
	 * A history range with nothing the policy extracts (replies, strangers' mail): written back as
	 * passed without a Queue message (1 row, the watermark's backlog side), as R1 passes a new range.
	 */
	passBacklog(range: { readonly from: number; readonly to: number }): void {
		this.host.transaction(() => {
			const mark = this.watermark();
			if (range.to !== this.back(mark) - 1) return;
			this.setWatermark(mark, { ...mark, back: range.from, done: mark.done ?? 0 });
		});
	}

	/**
	 * Counts one page of the backlog (`degreeCap` items, going down from where counting got to) by
	 * the policy, into the backlog row (1 row). Run by the alarm, never by a page view.
	 */
	countBacklog(): void {
		this.host.transaction(() => {
			const backlog = this.backlog();
			const from = backlog.counted ?? this.recallSince();
			if (from <= 0) {
				this.setBacklog({ ...backlog, items: backlog.items ?? 0, counted: 0 });
				return;
			}
			const rows = this.sql
				.exec<{ n: number; trust: string; channel: string; meta: string | null }>(
					`SELECT n, trust, channel, meta FROM item WHERE n <= ? ORDER BY n DESC LIMIT ?`,
					from,
					recallRules.degreeCap
				)
				.toArray();
			const settings = this.settings();
			const found = rows.filter((row) => extractionPolicy(subjectOf(row), settings).extract).length;
			const lowest = rows.length > 0 ? rows[rows.length - 1].n : 0;
			this.setBacklog({
				...backlog,
				items: (backlog.items ?? 0) + found,
				counted: rows.length < recallRules.degreeCap ? 0 : lowest - 1
			});
		});
	}

	/**
	 * The consumer could not extract a backlog batch (1 row; a `new` batch: nothing, as R1). A
	 * history batch is no longer out, and the history pauses to the next UTC day (for `no_key`, or
	 * until the settings change if that is sooner). A gap is no longer out; it waits for the next
	 * day's re-hand.
	 */
	extractionRefused(
		pointer: { readonly from: number; readonly to: number; readonly range?: string },
		reason: 'budget_used' | 'no_key' | 'failed',
		now: number
	): void {
		if (pointer.range !== 'history' && pointer.range !== 'gap') return;
		this.host.transaction(() => {
			const backlog = this.backlog();
			if (pointer.range === 'gap') {
				if (backlog.gap?.[0] !== pointer.from || backlog.gap[1] !== pointer.to) return;
				this.setBacklog({ ...backlog, gap: null });
				return;
			}
			const settings = this.settings();
			this.setBacklog({
				...backlog,
				handedAt: null,
				pausedUntil: (dayOf(now) + 1) * 86_400_000,
				pausedSettings: reason === 'no_key' ? (settings.updatedAt ?? 0) : null
			});
		});
	}

	/** Writes the watermark row (1 row), only when either half changed. */
	private setWatermark(before: Watermark, after: Watermark): void {
		if (sameWatermark(before, after)) return;
		this.host.setRaw(recallMeta.extractedThrough, watermarkValue(after));
		this.mark = after;
	}

	private itemTimes(
		from: number,
		to: number
	): { n: number; received_at: number; author: string; trust: string }[] {
		const span = Math.max(0, Math.min(to - from + 1, recallRules.degreeCap));
		return this.sql
			.exec<{ n: number; received_at: number; author: string; trust: string }>(
				`SELECT n, received_at, author, trust FROM item WHERE n >= ? AND n <= ? ORDER BY n LIMIT ?`,
				from,
				to,
				span
			)
			.toArray();
	}

	/**
	 * The ranges written back ahead of `extracted_through` (a batch whose `from` was past it, because
	 * an earlier batch's model call failed and is being retried): sorted, disjoint `[from, to]`.
	 */
	private ahead(): [number, number][] {
		const value = this.host.raw(recallMeta.extractedAhead);
		const list = typeof value === 'string' ? json<unknown>(value, []) : [];
		return Array.isArray(list)
			? list.filter(
					(range): range is [number, number] =>
						Array.isArray(range) && range.length === 2 && range.every(Number.isSafeInteger)
				)
			: [];
	}

	/**
	 * Day marks for the range's items (1 row per new day), and where the watermark goes (the caller
	 * writes it). A batch past the next item is remembered in `extracted_ahead` (1 row), and whenever the
	 * watermark moves it also moves through every remembered range it now reaches, which leave the
	 * list (1 row). A contiguous batch with nothing ahead writes nothing more than the watermark.
	 * `covered`: the batch was already at or before the watermark, or already remembered.
	 */
	private passed(
		range: readonly { n: number; received_at: number }[],
		batch: { readonly from: number; readonly to: number },
		before: number
	): { after: number; covered: boolean } {
		const firsts = new Map<number, number>();
		for (const row of range) {
			const day = dayOf(row.received_at);
			const first = firsts.get(day);
			if (first === undefined || row.n < first) firsts.set(day, row.n);
		}
		for (const [day, n] of firsts) {
			this.sql.exec(
				`INSERT INTO day_n (day, n) VALUES (?, ?)
				 ON CONFLICT (day) DO UPDATE SET n = excluded.n WHERE excluded.n < day_n.n`,
				day,
				n
			);
		}
		let after = advanceWatermark(before, batch);
		const ahead = this.ahead();
		let list = ahead;
		const covered =
			before >= batch.to || ahead.some(([from, to]) => from <= batch.from && batch.to <= to);
		if (after === before && !covered) list = remember(list, [batch.from, batch.to]);
		if (after !== before) {
			list = list.filter(([from, to]) => {
				if (to <= after) return false;
				if (from > after + 1) return true;
				after = to; // sorted and disjoint, so each one reached moves it on to the next
				return false;
			});
		}
		if (list !== ahead && JSON.stringify(list) !== JSON.stringify(ahead)) {
			this.host.setRaw(recallMeta.extractedAhead, JSON.stringify(list));
		}
		return { after, covered };
	}

	/**
	 * A node by key: the one the home has (a key is never a second node), or a new one with its
	 * aliases. A node the structural graph saw first gets its id now (2 rows: the row and the id's
	 * index entry), as a new node does. A known node gains the aliases it lacks and, if it had none,
	 * the label; a model's alias is a row of its own and never merges two nodes.
	 */
	private node(
		key: string,
		draft: NodeDraft | null,
		n: number,
		at: number,
		hubs: readonly string[],
		allocate: () => number,
		/** Who wrote the item the label comes from (rule 5d): kept with the label. */
		labelBy: string | null
	): { id: number; created: boolean } {
		const known = this.nodeByKey(key);
		let id: number;
		if (known) {
			id = known.id ?? allocate();
			if (known.id === null) {
				this.sql.exec(`UPDATE entity SET id = ? WHERE key = ?`, id, key);
			}
			if (draft?.label && known.label === null) {
				this.sql.exec(
					`UPDATE entity SET label = ?, label_by = ? WHERE key = ?`,
					draft.label,
					labelBy,
					key
				);
			}
		} else {
			id = allocate();
			this.sql.exec(
				`INSERT INTO entity (key, label, first_seen, last_seen, items, id, hub, label_by)
				 VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
				key,
				draft?.label ?? null,
				at,
				at,
				id,
				isAlwaysHub(key, hubs) ? 1 : 0,
				draft?.label ? labelBy : null
			);
		}
		const exact = exactOf(key);
		for (const alias of draft?.aliases ?? []) {
			const isExact = alias === exact;
			this.sql.exec(
				`INSERT OR IGNORE INTO alias (norm, entity, source, src) VALUES (?, ?, ?, ?)`,
				alias,
				id,
				isExact ? 'exact' : 'model',
				isExact ? null : n
			);
		}
		return { id, created: !known };
	}

	/**
	 * Closes the current fact a new claim replaces: the same subject, predicate, and object (by the
	 * reverse index), or subject and predicate for a literal (by the key prefix). The fact is the
	 * newest current claim there that is not a copy of the new claim's own fact, and it is closed in
	 * every copy: the owner's "due 10 July" and the LMS mail's "due 10 July" both close when the
	 * extension arrives, so an old date never stays current because two sources stated it. A copy of
	 * the new fact (the LMS mail's extension after the owner's) stays current beside it, so each
	 * source that stated it can be cited. Each closed claim's `valid_to` closes at the new claim's
	 * `valid_from` if it was open, or at its `valid_to` when the new claim ends it (`endsFrom`). One
	 * row per copy closed; 0 when there is none. Returns how many closed, and the replaced fact's
	 * `valid_from` (or, when only a copy of the new fact was there, that copy's, so a second "I
	 * dropped COMP3311" keeps the enrolment's start as the first did).
	 */
	private supersede(
		claim: ClaimDraft,
		newId: number
	): { readonly from: number | null; readonly closed: number } {
		const none = { from: null, closed: 0 };
		const old = claim.supersedes;
		if (!old) return none;
		const s = this.nodeByKey(old.subject)?.id;
		if (s === undefined || s === null) return none;
		type Current = Pick<ClaimRow, 's' | 'p' | 'valid_from' | 'id' | 'valid_to' | 'v'>;
		let current: Current[];
		if (old.object !== null) {
			const o = this.nodeByKey(old.object)?.id;
			if (o === undefined || o === null) return none;
			current = this.sql
				.exec<ClaimRow>(
					`SELECT s, p, valid_from, id, valid_to, v FROM claim
					 WHERE o = ? AND p = ? AND s = ? AND superseded_by IS NULL
					 ORDER BY valid_from DESC LIMIT ?`,
					o,
					old.predicate,
					s,
					recallRules.degreeCap
				)
				.toArray();
		} else {
			current = this.sql
				.exec<ClaimRow>(
					`SELECT s, p, valid_from, id, valid_to, v FROM claim
					 WHERE s = ? AND p = ? AND o IS NULL AND superseded_by IS NULL
					 ORDER BY valid_from DESC, id DESC LIMIT ?`,
					s,
					old.predicate,
					recallRules.degreeCap
				)
				.toArray();
		}
		const sameTriple =
			old.subject === claim.subject &&
			old.predicate === claim.predicate &&
			old.object === claim.object;
		const copiesNew = (row: Current) =>
			sameTriple &&
			row.v === claim.value &&
			row.valid_to === claim.validTo &&
			(row.valid_from === claim.validFrom || endsSameFact(claim));
		const fact = current.find((row) => !copiesNew(row));
		if (!fact) return { from: current.find(copiesNew)?.valid_from ?? null, closed: 0 };
		const copies = current.filter(
			(row) =>
				!copiesNew(row) &&
				row.v === fact.v &&
				row.valid_from === fact.valid_from &&
				row.valid_to === fact.valid_to
		);
		for (const row of copies) {
			this.sql.exec(
				`UPDATE claim SET superseded_by = ?, valid_to = COALESCE(valid_to, ?)
				 WHERE s = ? AND p = ? AND valid_from = ? AND id = ?`,
				newId,
				endsSameFact(claim) ? claim.validTo : claim.validFrom,
				row.s,
				row.p,
				row.valid_from,
				row.id
			);
		}
		return { from: fact.valid_from, closed: copies.length };
	}

	private insertClaim(
		claim: ClaimDraft,
		at: { id: number; s: number; o: number | null; src: number; trust: Trust }
	): void {
		this.sql.exec(
			`INSERT INTO claim (${claimColumns}) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`,
			at.s,
			claim.predicate,
			claim.validFrom,
			at.id,
			at.o,
			claim.value,
			claim.validTo,
			at.src,
			claim.span[0],
			claim.span[1],
			at.trust,
			claim.confidence
		);
	}

	// --- the item view ---------------------------------------------------------------------------

	/**
	 * What extraction made of one item: the record's point read, its claims by key, and the nodes
	 * they name in one keyed read. Spans are cut from the item's body. Reads only.
	 */
	itemExtraction(row: {
		n: number;
		trust: string;
		channel: string;
		meta: string | null;
		body: string;
	}): ItemExtraction {
		const policy = extractionPolicy(subjectOf(row), this.settings());
		const stored = this.sql
			.exec<ExtractionRow>(`SELECT version, claims, nodes FROM extraction WHERE n = ?`, row.n)
			.toArray()[0];
		let record: { version: number; claims: ClaimView[]; nodes: NodeView[] } | null = null;
		if (stored) {
			const keys = json<ClaimKey[]>(stored.claims, []);
			const claimRows = keys
				.map(
					([s, p, validFrom, id]) =>
						this.sql
							.exec<ClaimRow>(
								`SELECT ${claimColumns} FROM claim WHERE s = ? AND p = ? AND valid_from = ? AND id = ?`,
								s,
								p,
								validFrom,
								id
							)
							.toArray()[0]
				)
				.filter((claim): claim is ClaimRow => claim !== undefined);
			const named = json<number[]>(stored.nodes, []);
			const wanted = [
				...new Set([...named, ...claimRows.flatMap((claim) => [claim.s, claim.o ?? claim.s])])
			];
			const nodes = new Map(
				(wanted.length === 0
					? []
					: this.sql
							.exec<NodeRow>(
								`SELECT ${nodeColumns} FROM entity WHERE id IN (${wanted.map(() => '?').join(', ')})`,
								...wanted
							)
							.toArray()
				).map((node) => [node.id!, toNodeView(node)])
			);
			const missing = (id: number): NodeView => ({ id, key: '', kind: '', label: null });
			record = {
				version: stored.version,
				claims: claimRows.map((claim) => ({
					id: claim.id,
					subject: nodes.get(claim.s) ?? missing(claim.s),
					predicate: claim.p,
					object: claim.o === null ? null : (nodes.get(claim.o) ?? missing(claim.o)),
					value: claim.v,
					validFrom: new Date(claim.valid_from).toISOString(),
					validTo: claim.valid_to === null ? null : new Date(claim.valid_to).toISOString(),
					supersededBy: claim.superseded_by,
					span: {
						start: claim.span_start,
						end: claim.span_end,
						text: row.body.slice(claim.span_start, claim.span_end)
					},
					trust: claim.trust as Trust,
					confidence: claim.conf
				})),
				nodes: named.map((id) => nodes.get(id)).filter((node): node is NodeView => !!node)
			};
		}
		const mark = this.watermark();
		return itemExtractionOf({
			policy,
			record,
			extractedThrough: mark.through,
			recallSince: this.recallSince(),
			history: { on: this.settings().history, through: this.back(mark) },
			n: row.n
		});
	}

	// --- the read methods (R2's tools wrap them) ------------------------------------------------

	/**
	 * The nodes a name resolves to: a node key (`course:comp2041`, `place:…`, `agent:…`) or an email
	 * by key, and any name by `alias`, normalised. Every candidate is returned: an ambiguous name
	 * says so, and nothing is merged.
	 */
	resolve(name: string, cap: number = recallRules.degreeCap): RecallPage<RecallNode> {
		const hubs = this.hubs();
		const found = new Map<string, RecallNode>();
		const email = normaliseEmail(name);
		const key = isNodeKey(name.trim()) ? name.trim() : email ? `person:${email}` : null;
		if (key) {
			const node = this.nodeByKey(key);
			if (node) found.set(node.key, toRecallNode(node, hubs));
		}
		const norm = normaliseAlias(name);
		const rows = norm ? this.aliasNodes(norm, cap + 1) : [];
		for (const row of rows) found.set(row.key, toRecallNode(row, hubs));
		return { items: [...found.values()].slice(0, cap), truncated: rows.length > cap };
	}

	/**
	 * A subject's claims of one predicate, newest first, on the claim key `(s, p, valid_from, id)`.
	 * With a window `[from, to)`: an interval predicate (`enrolled-in`) is every claim that began
	 * before the window's end, filtered on `valid_to` (the subject's earlier intervals are read);
	 * a point event is a key range inside the window. Current claims only unless `current` is false
	 * (history on request).
	 */
	claims(
		subject: number,
		predicate: string,
		window: Window | null = null,
		current = true,
		cap: number = recallRules.degreeCap
	): RecallPage<Claim> {
		const [where, bindings] = this.windowed('s', subject, predicate, window, current);
		const rows = this.sql
			.exec<ClaimRow>(
				`SELECT ${claimColumns} FROM claim WHERE ${where}
				 ORDER BY valid_from DESC, id DESC LIMIT ?`,
				...bindings,
				cap + 1
			)
			.toArray();
		return page(rows.map(toClaim), cap);
	}

	/** The reverse hop: claims of one predicate whose object is this node, by `claim_opf_idx`. */
	claimsAbout(
		object: number,
		predicate: string,
		window: Window | null = null,
		current = true,
		cap: number = recallRules.degreeCap
	): RecallPage<Claim> {
		const [where, bindings] = this.windowed('o', object, predicate, window, current);
		const rows = this.sql
			.exec<ClaimRow>(
				`SELECT ${claimColumns} FROM claim WHERE ${where} ORDER BY valid_from DESC LIMIT ?`,
				...bindings,
				cap + 1
			)
			.toArray();
		return page(rows.map(toClaim), cap);
	}

	private windowed(
		side: 's' | 'o',
		node: number,
		predicate: string,
		window: Window | null,
		current: boolean
	): [string, SqlValue[]] {
		const where = [`${side} = ?`, 'p = ?'];
		const bindings: SqlValue[] = [node, predicate];
		if (window) {
			if (isInterval(predicate)) {
				where.push('valid_from < ?', '(valid_to IS NULL OR valid_to > ?)');
			} else {
				where.push('valid_from < ?', 'valid_from >= ?');
			}
			bindings.push(window.to.getTime(), window.from.getTime());
		}
		if (current) where.push('superseded_by IS NULL');
		return [where.join(' AND '), bindings];
	}

	/**
	 * Items extraction has not reached that contain every term (case-insensitive), oldest first. It
	 * reads only past `extracted_through`, and at most `degreeCap` items past it: a lag beyond that
	 * says `truncated`, as does a match past `limit`.
	 */
	tail(terms: readonly string[], limit: number = recallRules.toolRows): Tail {
		const extractedThrough = this.watermark().through;
		const [{ newest }] = this.sql
			.exec<{ newest: number | null }>(`SELECT MAX(n) AS newest FROM item`)
			.toArray();
		const words = terms.map((term) => term.trim()).filter(Boolean);
		const bound = extractedThrough + recallRules.degreeCap;
		const rows =
			words.length === 0
				? []
				: this.sql
						.exec<{
							n: number;
							id: string;
							channel: string;
							author: string;
							trust: string;
							subject: string | null;
							body: string;
							received_at: number;
						}>(
							`SELECT n, id, channel, author, trust, subject, body, received_at FROM item
							 WHERE n > ? AND n <= ? AND ${words
									.map(() => `(body LIKE ? ESCAPE '\\' OR subject LIKE ? ESCAPE '\\')`)
									.join(' AND ')}
							 ORDER BY n LIMIT ?`,
							extractedThrough,
							bound,
							...words.flatMap((word) => [likeOf(word), likeOf(word)]),
							limit + 1
						)
						.toArray();
		const latest = Number(newest ?? 0);
		return {
			items: rows.slice(0, limit).map((row) => ({
				n: row.n,
				id: row.id,
				channel: row.channel as Channel,
				author: row.author,
				trust: row.trust as Trust,
				subject: row.subject,
				body: row.body,
				receivedAt: new Date(row.received_at)
			})),
			truncated: rows.length > limit || latest > bound,
			extractedThrough,
			newest: latest
		};
	}

	/**
	 * A window as an `n` range by the day marks: two point reads. `from` is the first item of the
	 * window's first marked day (past everything marked, the next item to extract); `to` is the
	 * first item of the first marked day on or after the window's end, or null.
	 */
	dayBounds(window: Window): DayBounds {
		const first = (day: number) =>
			this.sql
				.exec<{ n: number }>(`SELECT n FROM day_n WHERE day >= ? ORDER BY day LIMIT 1`, day)
				.toArray()[0]?.n ?? null;
		const from = first(dayOf(window.from.getTime())) ?? this.watermark().through + 1;
		const to = first(dayOf(window.to.getTime() - 1) + 1);
		return { from, to };
	}
}
