import type { Channel, Trust } from '../../domain/item';
import { isNodeKey, recallRules, type ReadPointerView } from '../../domain/recall';
import {
	quoteOf,
	turnToolRules,
	type AnswerHeader,
	type ClaimRow,
	type ContentPiece,
	type Quote,
	type QuoteSource,
	type ReadRow,
	type RecallCall,
	type ResolveRow,
	type SourceRef,
	type TailRow,
	type ToolAnswer,
	type ToolData,
	type ToolError
} from '../../domain/turn-tools';
import type { ReadRecord } from '../../ports/turn-homes';
import { nodeColumns, type NodeRow } from './recall-schema';
import { actionIdOf, type RecallHost, type RecallStore } from './recall-store';

// The recall tools' answers inside one agent's home (recall R2, seam 4): the store's read methods
// (`recall-store.ts`, R1) wrapped as the five tools' answers, with every claim's quoted words; the
// read pointers a turn leaves when it reads a thread; and the cause chain an action records. Every
// read is a key prefix, a point read, or `LIMIT rows + 1`, and every answer is at most
// `turnToolRules.rows` rows and `dataMax` characters. Answers write nothing.
//
// Trust (ADR 0005 as amended, decision 3): the words an answer quotes are inline only when they are
// the agent's own or an owner's instruction; anything else is a content piece (`quoteOf`), and an
// answer with any piece is tainted.

type ItemRow = {
	n: number;
	id: string;
	channel: string;
	author: string;
	trust: string;
	subject: string | null;
	body: string;
	meta: string | null;
	received_at: number;
	cause_id: string | null;
};

const itemColumns = `n, id, channel, author, trust, subject, body, meta, received_at, cause_id`;

type PointerRow = {
	id: number;
	place: number;
	address: string;
	version: number;
	from_version: number;
	seen_at: number;
	turn: string | null;
	meta: string | null;
};

const pointerColumns = `id, place, address, version, from_version, seen_at, turn, meta`;

/**
 * A `claims` answer without `history`: the current claims, each followed by what it directly
 * replaced (`current: false`, `replacedBy` its id), so "due 14 July" comes with "was 10 July" and
 * every source that stated either. Read from one history page of twice the rows, newest first; a
 * claim replaced by something no longer current is left out. `truncated` when either cut.
 */
function withReplaced<T extends { readonly id: number; readonly supersededBy: number | null }>(
	page: { readonly items: readonly T[]; readonly truncated: boolean },
	cap: number
): { readonly items: readonly T[]; readonly truncated: boolean } {
	const current = new Set(
		page.items.flatMap((claim) => (claim.supersededBy === null ? [claim.id] : []))
	);
	const kept = page.items.filter(
		(claim) => claim.supersededBy === null || current.has(claim.supersededBy)
	);
	return { items: kept.slice(0, cap), truncated: page.truncated || kept.length > cap };
}

/** `read_ptr.meta` (home migration 12): the forum's label and the topics, so a pointer answers alone. */
interface PointerMeta {
	readonly label: string | null;
	/** `[id, key]` of each topic node. */
	readonly topics: readonly (readonly [number, string])[];
}

function pointerMetaOf(text: string | null): PointerMeta {
	if (!text) return { label: null, topics: [] };
	try {
		const value = JSON.parse(text) as { label?: unknown; topics?: unknown };
		const topics = Array.isArray(value.topics)
			? value.topics.filter(
					(topic): topic is [number, string] =>
						Array.isArray(topic) && Number.isSafeInteger(topic[0]) && typeof topic[1] === 'string'
				)
			: [];
		return { label: typeof value.label === 'string' ? value.label : null, topics };
	} catch {
		return { label: null, topics: [] };
	}
}

/** The forum's key, from the thread's address (`place:<id>/thread/<id>`). */
const forumOf = (address: string) => address.slice(0, Math.max(0, address.indexOf('/thread/')));

/** What an answer is, before the home adds what it read. */
export interface Answered {
	readonly answer: ToolAnswer;
	readonly tainted: boolean;
	/** Rows the answer returned. */
	readonly rows: number;
}

const iso = (ms: number) => new Date(ms).toISOString();

function error(tool: RecallCall['tool'], code: ToolError, message: string): Answered {
	return { answer: { data: { tool, error: code, message }, content: [] }, tainted: false, rows: 0 };
}

/**
 * Rows built one at a time while the answer's data stays inside `dataMax`: a row that would cross it
 * is dropped with the content pieces it added, and the answer says `truncated`.
 */
function fitted<T>(
	build: readonly (() => T)[],
	pieces: ContentPiece[],
	base: number
): { rows: T[]; cut: boolean } {
	const rows: T[] = [];
	let size = base;
	for (const make of build) {
		const before = pieces.length;
		const row = make();
		const length = JSON.stringify(row).length + 1;
		if (size + length > turnToolRules.dataMax) {
			pieces.length = before;
			return { rows, cut: true };
		}
		size += length;
		rows.push(row);
	}
	return { rows, cut: false };
}

/** A label, a title, or a subject on one line, at most `labelMax` characters (rule 5d). */
function line(text: string, max: number = turnToolRules.labelMax): string {
	const flat = text
		// eslint-disable-next-line no-control-regex
		.replace(/[\u0000-\u001f\u007f]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** A pointer's id from its time: `at × 8 + k`, so the id is the time index (decision 6). */
const pointerBase = (ms: number) => ms * 8;

export class RecallAnswers {
	/** When the item at the watermark arrived: items never change, so one read per watermark. */
	private asOf: { n: number; at: number } | null = null;

	constructor(
		private readonly host: RecallHost,
		private readonly store: RecallStore,
		private readonly home: {
			/** A hook's `givenTo`, for a content piece's label. */
			readonly hookLabel: (author: string) => string | null;
			/** This home's agent id (never changes once born). */
			readonly agentId: () => string | null;
			/** The newest item `n`, as the home keeps it. */
			readonly newest: () => number;
		}
	) {}

	private get sql() {
		return this.host.sql;
	}

	private agentKey(): string | null {
		const agentId = this.home.agentId();
		return agentId ? `agent:${agentId}` : null;
	}

	/**
	 * Answers one recall call. Read-only. `recall_off` when the owner turned recall off;
	 * `not_found` for a key or an item the home does not have.
	 */
	answer(call: RecallCall): Answered {
		if (!this.store.settings().on) {
			return error(call.tool, 'recall_off', 'Recall is turned off for this agent.');
		}
		switch (call.tool) {
			case 'resolve':
				return this.resolve(call.name);
			case 'claims':
				return this.claims(call);
			case 'reads':
				return this.reads(call);
			case 'cause':
				return this.cause(call.item);
			case 'tail':
				return this.tail(call.terms);
		}
	}

	// --- the header -------------------------------------------------------------------------------

	/**
	 * `asOf` (when the item at `extracted_through` arrived) and the lag in items: the watermark's one
	 * `meta` read, and the item's time once per watermark (an item's time never changes).
	 */
	private header(truncated: boolean): AnswerHeader {
		const through = this.store.watermark().through;
		if (through > 0 && this.asOf?.n !== through) {
			const row = this.sql
				.exec<{ received_at: number }>(`SELECT received_at FROM item WHERE n = ?`, through)
				.toArray()[0];
			this.asOf = row ? { n: through, at: row.received_at } : null;
		}
		return {
			asOf: through > 0 && this.asOf?.n === through ? iso(this.asOf.at) : null,
			lag: Math.max(0, this.home.newest() - through),
			truncated
		};
	}

	// --- sources -----------------------------------------------------------------------------------

	private itemByN(n: number): ItemRow | undefined {
		return this.sql.exec<ItemRow>(`SELECT ${itemColumns} FROM item WHERE n = ?`, n).toArray()[0];
	}

	private itemById(id: string): ItemRow | undefined {
		return this.sql.exec<ItemRow>(`SELECT ${itemColumns} FROM item WHERE id = ?`, id).toArray()[0];
	}

	/** What an answer says an item is: its id, kind, time, and who wrote it ('you' for the agent). */
	sourceOf(row: ItemRow): SourceRef {
		const own = row.author === this.agentKey() || row.trust === 'self';
		const kind: SourceRef['kind'] = own
			? actionIdOf(row.meta)
				? 'action'
				: 'reply'
			: row.channel === 'email'
				? 'mail'
				: row.channel === 'webhook'
					? 'webhook'
					: 'message';
		return { item: row.id, kind, at: iso(row.received_at), by: own ? 'you' : row.author };
	}

	/** Who an item's words are from, for `quoteOf`: its trust, its author, and a content label. */
	private quoteSource(row: ItemRow, source: SourceRef): QuoteSource {
		const channel = row.channel as Channel;
		const address = row.author.startsWith('person:') ? row.author.slice(7) : row.author;
		const label =
			channel === 'email'
				? `mail from ${address}`
				: channel === 'webhook'
					? `webhook ${this.home.hookLabel(row.author) ?? row.author}`
					: `message from ${row.author}`;
		return { trust: row.trust as Trust, by: source.by, label };
	}

	/**
	 * A node's label as an answer carries it (rule 5d): the words of whoever wrote the item it came
	 * from (`entity.label_by`), so inline only for an owner's or the agent's own, else a content
	 * piece, its source named by the node's key. A label nobody is known to have written is someone
	 * else's.
	 */
	private labelQuote(
		node: { readonly key: string; readonly label: string | null; readonly labelBy: string | null },
		pieces: ContentPiece[]
	): Quote | null {
		if (!node.label) return null;
		const by = node.labelBy ?? '';
		const space = by.indexOf(' ');
		const trust = (space > 0 ? by.slice(0, space) : 'content') as Trust;
		const author = space > 0 ? by.slice(space + 1) : 'unknown';
		const source: QuoteSource = {
			trust: author === this.agentKey() ? 'self' : trust,
			by: author === this.agentKey() ? 'you' : author,
			label: `label of ${node.key}`
		};
		return quoteOf(source, line(node.label), pieces, turnToolRules.labelMax);
	}

	/** Nodes by id, in one keyed read. */
	private nodesById(ids: readonly number[]): Map<number, NodeRow> {
		const wanted = [...new Set(ids)];
		if (wanted.length === 0) return new Map();
		const rows = this.sql
			.exec<NodeRow>(
				`SELECT ${nodeColumns} FROM entity WHERE id IN (${wanted.map(() => '?').join(', ')})`,
				...wanted
			)
			.toArray();
		return new Map(rows.map((row) => [row.id!, row]));
	}

	private nodeByKey(key: string): NodeRow | undefined {
		return this.sql
			.exec<NodeRow>(`SELECT ${nodeColumns} FROM entity WHERE key = ?`, key)
			.toArray()[0];
	}

	// --- resolve, claims, tail ---------------------------------------------------------------------

	private resolve(name: string): Answered {
		const page = this.store.resolve(name, turnToolRules.rows);
		const pieces: ContentPiece[] = [];
		const rows: ResolveRow[] = page.items.map((node) => ({
			key: node.key,
			kind: node.kind,
			label: this.labelQuote(node, pieces),
			hub: node.hub
		}));
		return {
			answer: {
				data: { tool: 'resolve', ...this.header(page.truncated), rows },
				content: pieces
			},
			tainted: pieces.length > 0,
			rows: rows.length
		};
	}

	private claims(call: Extract<RecallCall, { tool: 'claims' }>): Answered {
		const key = call.subject ?? call.object;
		if (!key || !isNodeKey(key)) {
			return error('claims', 'invalid_arguments', 'Give a subject or an object: a key.');
		}
		const node = this.nodeByKey(key);
		if (!node) return error('claims', 'not_found', `Nothing is remembered as ${key}.`);
		const read = (id: number, cap: number) =>
			call.subject !== null
				? this.store.claims(id, call.predicate, call.window, false, cap)
				: this.store.claimsAbout(id, call.predicate, call.window, false, cap);
		const page =
			node.id === null
				? { items: [], truncated: false }
				: call.history
					? read(node.id, turnToolRules.rows)
					: withReplaced(read(node.id, 2 * turnToolRules.rows), turnToolRules.rows);
		// The asked node's key is known: only the other side of each claim is read, in one keyed read.
		const nodes = this.nodesById(
			page.items.flatMap((claim) =>
				call.subject !== null ? (claim.object === null ? [] : [claim.object]) : [claim.subject]
			)
		);
		// One point read per distinct source item: at most `rows`.
		const sources = new Map<number, ItemRow | undefined>();
		for (const claim of page.items) {
			if (claim.source > 0 && !sources.has(claim.source)) {
				sources.set(claim.source, this.itemByN(claim.source));
			}
		}
		const pieces: ContentPiece[] = [];
		const header = this.header(page.truncated);
		const built = fitted(
			page.items.map((claim) => (): ClaimRow => {
				const item = claim.source > 0 ? sources.get(claim.source) : undefined;
				const source: SourceRef = item
					? this.sourceOf(item)
					: { item: `read:${-claim.source}`, kind: 'read', at: iso(claim.validFrom), by: 'you' };
				const quote = item
					? quoteOf(
							this.quoteSource(item, source),
							item.body.slice(claim.span.start, claim.span.end),
							pieces
						)
					: '';
				const object = claim.object === null ? undefined : nodes.get(claim.object);
				const labelled = call.object !== null ? node : object;
				// A literal is the extractor's reading of the claim's own item: quoted as that item is.
				const value =
					claim.value === null
						? null
						: quoteOf(
								item
									? this.quoteSource(item, source)
									: { trust: 'content', by: 'unknown', label: `value of claim ${claim.id}` },
								line(claim.value),
								pieces,
								turnToolRules.labelMax
							);
				return {
					id: claim.id,
					subject: call.subject ?? nodes.get(claim.subject)?.key ?? '',
					predicate: claim.predicate,
					object: call.object ?? object?.key ?? null,
					objectLabel: labelled
						? this.labelQuote({ ...labelled, labelBy: labelled.label_by }, pieces)
						: null,
					value,
					from: iso(claim.validFrom),
					to: claim.validTo === null ? null : iso(claim.validTo),
					current: claim.supersededBy === null,
					replacedBy: claim.supersededBy,
					source,
					quote,
					confidence: claim.confidence
				};
			}),
			pieces,
			JSON.stringify({ tool: 'claims', ...header, rows: [] }).length
		);
		const data: ToolData = {
			tool: 'claims',
			...header,
			truncated: header.truncated || built.cut,
			rows: built.rows
		};
		return {
			answer: { data, content: pieces },
			tainted: pieces.length > 0,
			rows: built.rows.length
		};
	}

	private tail(terms: readonly string[]): Answered {
		if (terms.length === 0 || terms.length > turnToolRules.tailTerms) {
			return error('tail', 'invalid_arguments', `Give 1 to ${turnToolRules.tailTerms} words.`);
		}
		const tail = this.store.tail(terms, turnToolRules.rows);
		const pieces: ContentPiece[] = [];
		const header = this.header(tail.truncated);
		const built = fitted(
			tail.items.map((item) => (): TailRow => {
				const row: ItemRow = {
					n: item.n,
					id: item.id,
					channel: item.channel,
					author: item.author,
					trust: item.trust,
					subject: item.subject,
					body: item.body,
					meta: null,
					received_at: item.receivedAt.getTime(),
					cause_id: null
				};
				const source = this.sourceOf(row);
				return {
					item: item.id,
					kind: source.kind,
					at: source.at,
					by: source.by,
					subject:
						item.subject === null
							? null
							: quoteOf(
									this.quoteSource(row, source),
									line(item.subject),
									pieces,
									turnToolRules.labelMax
								),
					text: quoteOf(this.quoteSource(row, source), item.body, pieces, turnToolRules.tailTextMax)
				};
			}),
			pieces,
			JSON.stringify({ tool: 'tail', ...header, rows: [] }).length
		);
		return {
			answer: {
				data: {
					tool: 'tail',
					...header,
					truncated: header.truncated || built.cut,
					rows: built.rows
				},
				content: pieces
			},
			tainted: pieces.length > 0,
			rows: built.rows.length
		};
	}

	// --- reads and cause ---------------------------------------------------------------------------

	/**
	 * Read pointers as answer rows, each from its own row: no node is read. A forum's label is a
	 * member's words (rule 5d): always a content piece, its source named by the forum's key.
	 */
	private readRows(
		pointers: readonly PointerRow[],
		pieces: ContentPiece[],
		shared?: Map<number, number>
	): ReadRow[] {
		return pointers.map((row) => {
			const meta = pointerMetaOf(row.meta);
			const forum = forumOf(row.address);
			return {
				pointer: row.id,
				forum,
				forumLabel:
					meta.label === null
						? null
						: quoteOf(
								{ trust: 'content', by: 'place', label: `label of ${forum}` },
								line(meta.label),
								pieces,
								turnToolRules.labelMax
							),
				thread: row.address,
				fromVersion: row.from_version,
				version: row.version,
				readAt: iso(row.seen_at),
				topics: meta.topics.map(([, key]) => key),
				...(shared ? { sharedTopics: shared.get(row.id) ?? 0 } : {})
			};
		});
	}

	/**
	 * Threads read in a window, newest first, at most `rows`. With topics, topic first: each topic's
	 * `mention` rows by the pointers' negative id range (decision 6), joined to their pointers,
	 * ordered by how many of the topics each shares; else forum first, each forum's
	 * `read_place_idx (place, rowid)` range. Never opens a forum.
	 */
	private reads(call: Extract<RecallCall, { tool: 'reads' }>): Answered {
		if (
			(call.places.length === 0 && call.topics.length === 0) ||
			call.places.length > turnToolRules.placesPerReads ||
			call.topics.length > turnToolRules.topicsPerRead
		) {
			return error(
				'reads',
				'invalid_arguments',
				`Give up to ${turnToolRules.placesPerReads} forums or up to ${turnToolRules.topicsPerRead} topics.`
			);
		}
		const low = pointerBase(call.window.from.getTime());
		const high = pointerBase(call.window.to.getTime());
		const places = call.places
			.map((key) => this.nodeByKey(key)?.id)
			.filter((id): id is number => typeof id === 'number');
		const topics = call.topics
			.map((key) => this.nodeByKey(key)?.id)
			.filter((id): id is number => typeof id === 'number');
		const cap = turnToolRules.rows;
		let pointers: PointerRow[] = [];
		let truncated = false;
		let shared: Map<number, number> | undefined;

		if (call.topics.length > 0) {
			shared = new Map();
			const found = new Map<number, PointerRow>();
			const inPlaces =
				places.length > 0 ? ` AND r.place IN (${places.map(() => '?').join(', ')})` : '';
			if (call.places.length === 0 || places.length > 0) {
				for (const topic of topics) {
					const rows = this.sql
						.exec<PointerRow>(
							`SELECT r.id, r.place, r.address, r.version, r.from_version, r.seen_at, r.turn,
								r.meta
							 FROM mention m JOIN read_ptr r ON r.id = -m.src
							 WHERE m.e = ? AND m.src > ? AND m.src <= ?${inPlaces}
							 ORDER BY m.src LIMIT ?`,
							topic,
							-high,
							-low,
							...places,
							recallRules.degreeCap + 1
						)
						.toArray();
					if (rows.length > recallRules.degreeCap) truncated = true;
					for (const row of rows.slice(0, recallRules.degreeCap)) {
						found.set(row.id, row);
						shared.set(row.id, (shared.get(row.id) ?? 0) + 1);
					}
				}
			}
			pointers = [...found.values()].sort(
				(a, b) => (shared!.get(b.id) ?? 0) - (shared!.get(a.id) ?? 0) || b.id - a.id
			);
		} else {
			for (const place of places) {
				const rows = this.sql
					.exec<PointerRow>(
						`SELECT ${pointerColumns} FROM read_ptr
						 WHERE place = ? AND id >= ? AND id < ? ORDER BY id DESC LIMIT ?`,
						place,
						low,
						high,
						cap + 1
					)
					.toArray();
				if (rows.length > cap) truncated = true;
				pointers.push(...rows.slice(0, cap));
			}
			pointers.sort((a, b) => b.id - a.id);
		}
		if (pointers.length > cap) truncated = true;
		const kept = pointers.slice(0, cap);
		const header = this.header(truncated);
		const pieces: ContentPiece[] = [];
		const built = fitted(
			kept.map((pointer) => () => this.readRows([pointer], pieces, shared)[0]),
			pieces,
			JSON.stringify({ tool: 'reads', ...header, rows: [] }).length
		);
		return {
			answer: {
				data: { tool: 'reads', ...header, truncated: truncated || built.cut, rows: built.rows },
				content: pieces
			},
			tainted: pieces.length > 0,
			rows: built.rows.length
		};
	}

	private pointersById(ids: readonly number[]): PointerRow[] {
		return ids
			.map(
				(id) =>
					this.sql
						.exec<PointerRow>(`SELECT ${pointerColumns} FROM read_ptr WHERE id = ?`, id)
						.toArray()[0]
			)
			.filter((row): row is PointerRow => row !== undefined);
	}

	/** A turn's pointers: its root's time to `until`, by rowid, matching the turn. At most `limit`. */
	private turnPointers(turn: string, from: number, until: number, limit: number): PointerRow[] {
		return this.sql
			.exec<PointerRow>(
				`SELECT ${pointerColumns} FROM read_ptr WHERE id >= ? AND id < ? AND turn = ?
				 ORDER BY id DESC LIMIT ?`,
				pointerBase(from),
				pointerBase(until + 1),
				turn,
				limit
			)
			.toArray();
	}

	/**
	 * Why an item exists (decision 7, tier 1): the item; for an action's item, its action's `cites`
	 * and the message that asked for it; for a plain reply, the message it answers and the threads
	 * that turn read. Point reads only.
	 */
	private cause(itemId: string): Answered {
		const row = this.itemById(itemId);
		if (!row) return error('cause', 'not_found', `There is no item ${itemId}.`);
		const item = this.sourceOf(row);
		let askedBy: SourceRef | null = null;
		let pointers: PointerRow[] = [];
		const actionId = actionIdOf(row.meta);
		const action = actionId
			? this.sql
					.exec<{ message_id: string; cites: string | null }>(
						`SELECT message_id, cites FROM action WHERE id = ?`,
						actionId
					)
					.toArray()[0]
			: undefined;
		const rootId = action?.message_id ?? (item.by === 'you' ? row.cause_id : null);
		const root = rootId ? this.itemById(rootId) : undefined;
		if (root) askedBy = this.sourceOf(root);
		if (action) {
			const cited = (() => {
				try {
					const list = JSON.parse(action.cites ?? '[]') as { id?: unknown }[];
					return Array.isArray(list)
						? list.map((each) => each?.id).filter((id): id is number => Number.isSafeInteger(id))
						: [];
				} catch {
					return [];
				}
			})();
			pointers = this.pointersById(cited.slice(0, turnToolRules.citesPerAction));
		} else if (root && item.by === 'you') {
			pointers = this.turnPointers(
				root.id,
				root.received_at,
				row.received_at,
				turnToolRules.citesPerAction
			);
		}
		const pieces: ContentPiece[] = [];
		const data: ToolData = {
			tool: 'cause',
			...this.header(false),
			item,
			askedBy,
			reads: this.readRows(pointers, pieces)
		};
		return {
			answer: { data, content: pieces },
			tainted: pieces.length > 0,
			rows: pointers.length
		};
	}

	// --- read pointers -----------------------------------------------------------------------------

	/** A pointer as an owner and an answer see it. */
	pointerViews(ids: readonly number[]): ReadPointerView[] {
		const pointers = this.pointersById(ids);
		const metas = new Map(pointers.map((row) => [row.id, pointerMetaOf(row.meta)]));
		// Topics' labels, in one keyed read (the item view; answers name topics by key only).
		const labels = this.nodesById(
			pointers.flatMap((row) => metas.get(row.id)!.topics.map(([id]) => id))
		);
		const kindOf = (key: string) => key.slice(0, Math.max(0, key.indexOf(':')));
		return pointers.map((row) => {
			const meta = metas.get(row.id)!;
			const forum = forumOf(row.address);
			return {
				id: row.id,
				forum: { id: row.place, key: forum, kind: kindOf(forum), label: meta.label },
				address: row.address,
				fromVersion: row.from_version,
				version: row.version,
				readAt: iso(row.seen_at),
				turn: row.turn,
				topics: meta.topics.map(([id, key]) => ({
					id,
					key,
					kind: kindOf(key),
					label: labels.get(id)?.label ?? null
				}))
			};
		});
	}

	/**
	 * Whether the turn rooted at `turn` (received at `from`) has left a read pointer by `until`: one
	 * bounded read of the pointers written since the root arrived. What makes `propose` and `settle`
	 * taint a turn that read a thread, whatever the consumer says.
	 */
	turnRead(turn: string, from: number, until: number): boolean {
		return (
			this.sql
				.exec(
					`SELECT 1 AS found FROM read_ptr WHERE id >= ? AND id < ? AND turn = ? LIMIT 1`,
					pointerBase(from),
					pointerBase(until + 1),
					turn
				)
				.toArray().length > 0
		);
	}

	/**
	 * Writes a thread read's pointer (decision 6): the forum's node (given an id if it has none),
	 * the pointer at `at × 8 + k`, and a `mention` row per topic the home knows (≤ 2). Once per
	 * (turn, address, version): a redelivered turn finds its pointer and writes nothing. Must run
	 * inside the caller's transaction. Null when the forum key is not a place.
	 */
	recordRead(
		read: ReadRecord,
		rootAt: number,
		allocate: () => number
	): { pointer: ReadPointerView; written: boolean } | null {
		if (!/^place:[^/\s]+$/.test(read.place) || !read.thread) return null;
		// `thread` is the thread's address (`place:<id>/thread/<id>`, as the turn passes it), or its
		// bare id in this forum. Either way the pointer keeps the address.
		const address = read.thread.startsWith('place:')
			? read.thread
			: `${read.place}/thread/${read.thread}`;
		if (!address.startsWith(`${read.place}/thread/`)) return null;
		const at = read.at.getTime();
		const existing = this.sql
			.exec<{ id: number }>(
				`SELECT id FROM read_ptr WHERE id >= ? AND turn = ? AND address = ? AND version = ? LIMIT 1`,
				pointerBase(Math.min(rootAt, at)),
				read.turn,
				address,
				read.version
			)
			.toArray()[0];
		if (existing) return { pointer: this.pointerViews([existing.id])[0], written: false };

		const forum = this.nodeByKey(read.place);
		let place: number;
		if (!forum) {
			place = allocate();
			this.sql.exec(
				`INSERT INTO entity (key, label, first_seen, last_seen, items, id, hub, label_by)
				 VALUES (?, ?, ?, ?, 1, ?, 0, ?)`,
				read.place,
				read.label,
				at,
				at,
				place,
				// A forum's label is a member's words (rule 5d).
				read.label === null ? null : 'content place'
			);
		} else if (forum.id === null) {
			place = allocate();
			this.sql.exec(`UPDATE entity SET id = ? WHERE key = ?`, place, read.place);
		} else {
			place = forum.id;
		}
		// Topics the home knows (a node recall has given an id), at most two: an unknown one is
		// dropped, so a read never costs more than its 4 rows (plan, "Out of R2").
		const topics: [number, string][] = [];
		for (const key of new Set(read.topics.filter(isNodeKey))) {
			const id = this.nodeByKey(key)?.id;
			if (typeof id === 'number' && id !== place && topics.length < turnToolRules.topicsPerRead) {
				topics.push([id, key]);
			}
		}
		const taken = new Set(
			this.sql
				.exec<{ id: number }>(
					`SELECT id FROM read_ptr WHERE id >= ? AND id < ?`,
					pointerBase(at),
					pointerBase(at) + 64
				)
				.toArray()
				.map((row) => row.id)
		);
		let id = pointerBase(at);
		while (taken.has(id)) id++;
		this.sql.exec(
			`INSERT INTO read_ptr (id, place, address, version, from_version, hash, seen_at, turn, meta)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			id,
			place,
			address,
			read.version,
			read.fromVersion,
			read.hash,
			at,
			read.turn,
			JSON.stringify({ label: read.label, topics })
		);
		for (const [topic] of topics) {
			this.sql.exec(`INSERT OR IGNORE INTO mention (e, src) VALUES (?, ?)`, topic, -id);
		}
		return { pointer: this.pointerViews([id])[0], written: true };
	}
}
