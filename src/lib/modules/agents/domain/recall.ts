import type { Channel, Trust } from './item';
import type { RecallToolName, ToolError } from './turn-tools';

// Recall: what an agent remembers of what it was told (features/agents/recall). An item is extracted
// after it arrives, never as part of arriving (ADR 0004, step 2), into nodes (the things it names)
// and claims (dated statements about them, each citing the exact span it came from). R1 builds the
// writing side: which items are extracted, what an extractor's answer must look like before the
// home keeps any of it, and how far extraction has got. Everything here is pure, so the consumer,
// the rehearsal extractor, and the home all decide the same way.

export const recallRules = {
	/** Claims kept per item; the rest are dropped and counted. */
	claimsPerItem: 4,
	/** Nodes kept per item; the rest are dropped and counted. */
	nodesPerItem: 6,
	/** Topics a read pointer names (R2). */
	topicsPerRead: 2,
	/** A hop that could still be large reads at most this many, then says it was truncated. */
	degreeCap: 1000,
	/** Rows a recall tool returns (R2). */
	toolRows: 20,
	/** Recall tool calls in one turn (R2). */
	toolCallsPerTurn: 12,
	/** Items handed to the extractor at once. */
	batch: 20,
	/**
	 * How long the oldest item past the hand-on mark waits for a full batch before a short batch is
	 * handed on: each batch costs fixed rows (its hand-on mark and its write-back), so a conversation
	 * is extracted twenty items at a time, at most this late.
	 */
	handOnDelayMs: 10 * 60_000,
	/** The extractor's version. A home extracts an item once per version. */
	extractorVersion: 1,
	/**
	 * Predicates that hold over a span of time. A claim with no `to` stays open (`validTo` null),
	 * because an enrolment is true until something ends it. Every other predicate is a point event
	 * (an assessment due, a submission, a penalty), so no `to` means it ends when it begins.
	 */
	intervalPredicates: ['enrolled-in'] as readonly string[],
	/** Aliases kept per node: its label and what the extractor proposed, normalised and deduplicated. */
	aliasesPerNode: 4,
	/** Longest label, alias, or literal value kept, in characters. */
	textMax: 200,
	/**
	 * What extracting one backlog item costs in tokens, for the Memory page's estimate (recall R2,
	 * seam 6), from R1's evaluation runs (`features/agents/recall/eval-*.json`: all 200 sources, 10
	 * batches of 20, 2026-12-14). Input: the extraction prompt over those batches as thinking counts
	 * it (`estimateInputTokens`), 35,272 tokens, 3,527 a batch, the instruction's 1,398 shared by
	 * 20 items: 177 an item. Output: what the dearer run paid (Muse Ember, 14,081 µUSD, 70.4 an
	 * item; Haiku 5.5 paid 57.8) less that input at the list price both share ($0.10 in, $0.50 out
	 * per million): 106 an item, reasoning included. A conservative figure: a page shows at most it.
	 */
	historyTokensPerItem: { input: 177, output: 106 },
	/** Share of a day's budget the backlog may reach (decision 9): turns keep the other half. */
	backlogBudgetShare: 0.5
} as const;

// The stored shapes.

/** One canonical thing the agent knows: a person, a course, an assessment, a forum, a topic. */
export interface Node {
	readonly id: number;
	/** `<kind>:<id>`, e.g. `course:comp2041`. Unique in the home. */
	readonly key: string;
	readonly kind: string;
	readonly label: string | null;
	readonly firstSeen: Date;
	/** Reachable only by typed predicates: an always-hub, or a node that kept reaching the cap. */
	readonly hub: boolean;
}

/**
 * A dated statement, as the home keeps it. Never edited, only closed: a later claim that replaces it
 * sets `supersededBy` and, if it was open, `validTo`.
 */
export interface Claim {
	readonly id: number;
	readonly subject: number;
	readonly predicate: string;
	/** A node, or null when the claim is about a literal `value`. */
	readonly object: number | null;
	readonly value: string | null;
	/** Epoch ms. */
	readonly validFrom: number;
	/** Epoch ms; null while it is still true. */
	readonly validTo: number | null;
	readonly supersededBy: number | null;
	/** The item `n` it came from (positive), or a read pointer's id, negated (R2). */
	readonly source: number;
	readonly span: { readonly start: number; readonly end: number };
	/** The source's trust: a claim from `content` is shown to a later turn as content. */
	readonly trust: Trust;
	/** 0–100, the extractor's own. */
	readonly confidence: number;
}

/**
 * A validated claim on node keys, before the home has given it or its nodes ids. Its source and
 * trust are the item it is filed under (`ItemWrite`).
 */
export interface ClaimDraft {
	readonly subject: string;
	readonly predicate: string;
	readonly object: string | null;
	readonly value: string | null;
	readonly validFrom: number;
	readonly validTo: number | null;
	/** The current claim this one replaces: the same subject and predicate, and object if it has one. */
	readonly supersedes: {
		readonly subject: string;
		readonly predicate: string;
		readonly object: string | null;
	} | null;
	/**
	 * Offsets into the item's body, `[start, end)`, in JavaScript string indices (UTF-16 code units),
	 * so `body.slice(start, end)` is the cited text.
	 */
	readonly span: readonly [number, number];
	readonly confidence: number;
}

/** A node an item names, validated: its key, and the normalised aliases it should resolve from. */
export interface NodeDraft {
	readonly key: string;
	readonly kind: string;
	readonly label: string | null;
	readonly aliases: readonly string[];
}

/** "The agent read this thread" (R2). Never a copy of the text. */
export interface ReadPointer {
	/** `seen_at * 8 + k`, so the id is the time index. */
	readonly id: number;
	/** The forum's node. */
	readonly place: number;
	/** `place:<id>/thread/<id>`. */
	readonly address: string;
	readonly fromVersion: number;
	/** The last post sequence read. */
	readonly version: number;
	readonly hash: string;
	readonly seenAt: Date;
	/** The turn's root item id. */
	readonly turn: string | null;
}

/** A read pointer as an owner and a tool answer see it (recall R2). */
export interface ReadPointerView {
	readonly id: number;
	readonly forum: NodeView;
	/** `place:<id>/thread/<id>`. */
	readonly address: string;
	readonly fromVersion: number;
	readonly version: number;
	/** ISO. */
	readonly readAt: string;
	/** The turn root's item id. */
	readonly turn: string | null;
	readonly topics: readonly NodeView[];
}

/**
 * A read an action cites (recall R2, decision 7): the turn's reads, stored as JSON in the action's
 * `cites` column (home migration 12), at most `turnToolRules.citesPerAction`.
 */
export interface CitedRead {
	/** The read pointer's id. */
	readonly id: number;
	readonly address: string;
	readonly version: number;
	/** ISO. */
	readonly readAt: string;
}

/**
 * What a turn's loop did (recall R2), kept in the reply item's `meta.recall`: no extra row. A later
 * turn sees the reply, never this.
 */
export interface TurnRecall {
	/** Model calls that answered. */
	readonly steps: number;
	readonly calls: readonly {
		readonly tool: RecallToolName | 'read_thread';
		readonly rows: number;
		readonly rowsRead: number;
		readonly truncated: boolean;
		readonly error: ToolError | null;
	}[];
	/** Pointer ids this turn wrote or was answered with, newest first, ≤ 12. */
	readonly reads: readonly number[];
}

/** What the owner decides is remembered (recall R2, decision 9). */
export interface RecallSettings {
	readonly on: boolean;
	/** Extract the backlog: items at or before `recall_since`. */
	readonly history: boolean;
	/** Extract `content` items arriving on these channels from now on. */
	readonly content: { readonly email: boolean; readonly webhook: boolean };
}

/** R1's behaviour, as the defaults. */
export const defaultRecallSettings: RecallSettings = {
	on: true,
	history: false,
	content: { email: false, webhook: false }
};

/** As kept in the home's `meta` (`recall_settings`, one JSON row). */
export interface StoredRecallSettings extends RecallSettings {
	/** The newest item `n` when the channel was last turned on; items at or before it stay unextracted. */
	readonly contentSince: { readonly email: number | null; readonly webhook: number | null };
	/** Epoch ms. */
	readonly updatedAt: number | null;
	readonly updatedBy: string | null;
}

/** An admin's change: only the fields given change. */
export interface RecallChange {
	readonly on?: boolean;
	readonly history?: boolean;
	readonly content?: { readonly email?: boolean; readonly webhook?: boolean };
}

/** The owner's view of recall (the Memory page, `GET /api/agents/<id>/recall`). */
export interface RecallStatus {
	readonly settings: RecallSettings;
	/** ISO. */
	readonly updatedAt: string | null;
	readonly updatedBy: string | null;
	/** How far remembering has got. */
	readonly remembered: { readonly through: string | null; readonly waiting: number };
	readonly history: {
		/** Items at or before `recall_since` the policy would extract. A kept counter, never a count per view. */
		readonly items: number;
		readonly remaining: number;
		/** ISO. */
		readonly pausedUntil: string | null;
	};
}

/** A stretch of time a recall hop is bounded by: `[from, to)`. */
export interface Window {
	readonly from: Date;
	readonly to: Date;
}

// The always-hubs: the owner's keys and the agent itself appear in nearly every item, so a mention
// of one carries no information and is never written.

export function alwaysHubs(home: {
	readonly agentId: string;
	readonly ownerKeys: readonly string[];
}): readonly string[] {
	return [...home.ownerKeys, `agent:${home.agentId}`];
}

export function isAlwaysHub(key: string, hubs: readonly string[]): boolean {
	return hubs.includes(key);
}

const nodeKeyPattern = /^[a-z][a-z0-9-]*:\S{1,320}$/;

/** `<kind>:<id>`, the kind lower-case, the id with no spaces: how every node is named. */
export function isNodeKey(value: unknown): value is string {
	return typeof value === 'string' && nodeKeyPattern.test(value);
}

const predicatePattern = /^[a-z][a-z0-9-]{0,63}$/;

// Punctuation that surrounds a name in running text: quotes, brackets, dashes, and sentence marks.
// `#`, `+`, `&`, and `@` are left alone, so "C#" and "C++" stay themselves.
const surrounding = String.raw`[\s\p{Ps}\p{Pe}\p{Pi}\p{Pf}\p{Pd}.,;:!?…'"*_]+`;
const surroundingPattern = new RegExp(`^${surrounding}|${surrounding}$`, 'gu');

/**
 * The form a name is looked up by in `alias`: compatibility forms folded (NFKD) and diacritics
 * removed, lower-cased, whitespace collapsed, and surrounding punctuation trimmed. "Software
 * Construction." and "software  construction" are the same alias.
 */
export function normaliseAlias(name: string): string {
	return name
		.normalize('NFKD')
		.replace(/\p{M}/gu, '')
		.toLowerCase()
		.replace(/\s+/g, ' ')
		.replace(surroundingPattern, '')
		.trim();
}

// Which items R1 extracts.

/** Why the policy skips an item: decided by its trust alone. */
export type PolicyReason = 'self' | 'content';

/**
 * Why an item's view says it is not extracted: the policy's reason, or `backlog`, an item that
 * arrived before the home had recall (at or before `recall_since`), which R2 extracts newest first.
 */
export type NotExtractedReason = PolicyReason | 'backlog';

export type ExtractionPolicy =
	{ readonly extract: true } | { readonly extract: false; readonly reason: PolicyReason };

/**
 * What the policy reads of an item. `actionId` is the action the item reports, or null. An action's
 * item is the agent's reply that an action's ending caused (`complete`): stage 6 stores it as a
 * `self` chat item, exactly like a plain reply, so trust alone cannot tell them apart. What does is
 * its receipt's cause, the action's ending receipt, which carries `action_id`; the home reads that
 * when it gathers a batch.
 */
export interface ExtractionSubject {
	readonly trust: Trust;
	readonly actionId: string | null;
	/** The item's channel: `content` is extracted per channel (recall R2). */
	readonly channel: Channel;
	/** The item's arrival number: `content` is extracted only past `contentSince`. */
	readonly n: number;
}

/**
 * Every `instruction` item (an owner's chat message, an owner's mail, an instructing webhook) and
 * every action's item is extracted. The agent's plain replies are `self`: they restate what the
 * turn read. `content` (mail from anyone else, a content webhook) is extracted only on a channel
 * the owner turned on (recall R2, decision 9), and only what arrived after it was turned on
 * (`contentSince`): what arrived before is never sent to a model.
 */
export function extractionPolicy(
	item: ExtractionSubject,
	settings: StoredRecallSettings
): ExtractionPolicy {
	if (item.actionId !== null) return { extract: true };
	if (item.trust === 'instruction') return { extract: true };
	if (item.trust === 'content' && contentChannelOn(item, settings)) return { extract: true };
	return { extract: false, reason: item.trust === 'self' ? 'self' : 'content' };
}

function contentChannelOn(item: ExtractionSubject, settings: StoredRecallSettings): boolean {
	const channel =
		item.channel === 'email' ? 'email' : item.channel === 'webhook' ? 'webhook' : null;
	if (!channel || !settings.content[channel]) return false;
	const since = settings.contentSince[channel];
	return since !== null && item.n > since;
}

/** R1's behaviour, as stored before any admin changed anything. */
export const defaultStoredRecallSettings: StoredRecallSettings = {
	...defaultRecallSettings,
	contentSince: { email: null, webhook: null },
	updatedAt: null,
	updatedBy: null
};

const flagOf = (value: unknown, fallback: boolean) =>
	typeof value === 'boolean' ? value : fallback;
const markOf = (value: unknown) =>
	typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;

/**
 * Reads the stored settings (`meta` `recall_settings`, JSON). Anything missing or unreadable is the
 * default, so a home that never changed them reads as R1, and a `content` channel with no mark
 * reads as off: a bad value never sends more to a model.
 */
export function storedRecallSettingsOf(raw: unknown): StoredRecallSettings {
	let value: unknown = raw;
	if (typeof raw === 'string') {
		try {
			value = JSON.parse(raw);
		} catch {
			value = null;
		}
	}
	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		return defaultStoredRecallSettings;
	}
	const stored = value as Record<string, unknown>;
	const content = (stored.content ?? {}) as Record<string, unknown>;
	const marks = (stored.contentSince ?? {}) as Record<string, unknown>;
	const email = markOf(marks.email);
	const webhook = markOf(marks.webhook);
	return {
		on: flagOf(stored.on, defaultRecallSettings.on),
		history: flagOf(stored.history, defaultRecallSettings.history),
		content: {
			email: flagOf(content.email, false) && email !== null,
			webhook: flagOf(content.webhook, false) && webhook !== null
		},
		contentSince: { email, webhook },
		updatedAt: markOf(stored.updatedAt),
		updatedBy: typeof stored.updatedBy === 'string' ? stored.updatedBy : null
	};
}

/**
 * An admin's change applied. A `content` channel turned on starts after `newest`, the newest item
 * now, so mail that arrived while it was off is never sent to a model; one turned off keeps its
 * mark until it is turned on again, which renews it. Fields not in the change stay as they were.
 */
export function changeRecallSettings(
	stored: StoredRecallSettings,
	change: RecallChange,
	at: { readonly newest: number; readonly at: number; readonly by: string }
): StoredRecallSettings {
	const turnedOn = (channel: 'email' | 'webhook') =>
		change.content?.[channel] === true && !stored.content[channel];
	return {
		on: change.on ?? stored.on,
		history: change.history ?? stored.history,
		content: {
			email: change.content?.email ?? stored.content.email,
			webhook: change.content?.webhook ?? stored.content.webhook
		},
		contentSince: {
			email: turnedOn('email') ? at.newest : stored.contentSince.email,
			webhook: turnedOn('webhook') ? at.newest : stored.contentSince.webhook
		},
		updatedAt: at.at,
		updatedBy: at.by
	};
}

/** The settings as an owner sees them: no marks. */
export function recallSettingsOf(stored: StoredRecallSettings): RecallSettings {
	return {
		on: stored.on,
		history: stored.history,
		content: { email: stored.content.email, webhook: stored.content.webhook }
	};
}

/**
 * Whether a turn is offered the recall tools (plan, "The loop", 1): recall is on, and its root is a
 * member's chat message or the owner's mail. Never a hook's turn (ADR 0005 rule 5c: a hook reads
 * only the constitution and its delivery, and recall is the owner's whole history).
 */
export function recallOffered(
	settings: Pick<RecallSettings, 'on'>,
	root: { readonly channel: Channel; readonly trust: Trust; readonly author: string }
): boolean {
	if (!settings.on) return false;
	if (root.channel === 'chat') return root.author.startsWith('user:');
	return root.channel === 'email' && root.trust === 'instruction';
}

// What the consumer is handed, and what the extractor answers.

/** An item the extractor is shown. Only items the policy extracts are in a batch. */
export interface ExtractableItem {
	readonly n: number;
	readonly id: string;
	readonly body: string;
	readonly trust: Trust;
	readonly channel: Channel;
	readonly receivedAt: Date;
}

export interface NodeView {
	/**
	 * Given when recall first names the node. 0 for a node only the structural graph has seen (an
	 * author, a thread, an address): no claim is about it yet, and its key is what names it.
	 */
	readonly id: number;
	readonly key: string;
	readonly kind: string;
	readonly label: string | null;
}

/**
 * The consumer's one home read for a batch (`extractionBatch(from, to)`). `from` and `to` are the
 * range handed on, which may hold items that are not extracted; `items` holds only those that are.
 */
export interface ExtractionBatch {
	readonly agentId: string;
	/**
	 * Who the agent is, from the home's own profile (as `TurnContext.agent`): the consumer's ledger
	 * scope for the model call. A home with no owner yet answers no batch.
	 */
	readonly agent: {
		readonly organizationId: string;
		readonly name: string;
		readonly jurisdiction: string | null;
	};
	readonly from: number;
	readonly to: number;
	readonly version: number;
	readonly items: readonly ExtractableItem[];
	/** The nodes a name found in the items already resolves to, by `alias`, one entry per name. */
	readonly candidates: readonly {
		readonly alias: string;
		readonly nodes: readonly NodeView[];
	}[];
	/** The always-hubs: the owner's keys and `agent:<id>`. Claims may name them; mentions may not. */
	readonly hubs: readonly string[];
}

/** The extractor's answer, as it is asked to give it. Nothing in it is trusted until validated. */
export interface ExtractionAnswer {
	readonly items: readonly {
		readonly n: number;
		readonly nodes: readonly { key: string; label?: string; aliases?: string[] }[];
		readonly claims: readonly {
			readonly s: string; // node key
			readonly p: string;
			readonly o?: string; // node key
			readonly v?: string; // literal
			readonly from: string; // ISO date or date-time
			readonly to?: string | null;
			readonly supersedes?: { s: string; p: string; o?: string }; // the claim it replaces
			readonly span: readonly [number, number];
			readonly conf: number;
		}[];
	}[];
}

/** One item's part of a write: what it produced, or that it named nothing (no record is written). */
export type ItemWrite =
	| { readonly n: number; readonly found: 'nothing' }
	| {
			readonly n: number;
			readonly found: 'facts';
			/** The item's trust, carried onto every claim. */
			readonly trust: Trust;
			/** The nodes it names, as the extractor declared them. Claims may also name candidates. */
			readonly nodes: readonly NodeDraft[];
			readonly claims: readonly ClaimDraft[];
	  };

/**
 * What `recordExtraction` takes: the batch's range and version, and one entry per extractable item,
 * oldest first. The home moves `extracted_through` by `advanceWatermark(from, to)`.
 */
export interface ExtractionWrite {
	readonly from: number;
	readonly to: number;
	readonly version: number;
	readonly items: readonly ItemWrite[];
}

export const claimDropReasons = [
	'unknown_item',
	'shape',
	'span',
	'date',
	'hub_mention',
	'unknown_node',
	'cap'
] as const;
export type ClaimDropReason = (typeof claimDropReasons)[number];

export const nodeDropReasons = ['unknown_item', 'key', 'cap'] as const;
export type NodeDropReason = (typeof nodeDropReasons)[number];

/** What validation dropped, by reason: the `recall` meter's `dropped`. */
export interface ExtractionDropped {
	readonly claims: Readonly<Record<ClaimDropReason, number>>;
	readonly nodes: Readonly<Record<NodeDropReason, number>>;
}

export type ValidatedExtraction =
	| { readonly ok: true; readonly write: ExtractionWrite; readonly dropped: ExtractionDropped }
	/** The answer is not the shape at all. Nothing is kept; the consumer treats it as a failed call. */
	| { readonly ok: false; readonly reason: 'unreadable' };

// The item view's extraction (R1).

export interface ClaimView {
	readonly id: number;
	readonly subject: NodeView;
	readonly predicate: string;
	readonly object: NodeView | null;
	readonly value: string | null;
	/** ISO. */
	readonly validFrom: string;
	readonly validTo: string | null;
	readonly supersededBy: number | null;
	readonly span: { readonly start: number; readonly end: number; readonly text: string };
	readonly trust: Trust;
	readonly confidence: number;
}

export type ItemExtraction =
	| {
			readonly state: 'extracted';
			/** 0 when the item named nothing, so no record was written. */
			readonly version: number;
			readonly claims: readonly ClaimView[];
			readonly nodes: readonly NodeView[];
	  }
	| { readonly state: 'pending'; readonly extractedThrough: number }
	| { readonly state: 'not_extracted'; readonly reason: NotExtractedReason };

/**
 * An item's extraction state, read with no extra row (plan, "Two watermarks"). A record means it was
 * extracted. With no record: an item the policy skips says why; one that arrived before the home
 * had recall (at or before `recallSince`) is the backlog; one past the watermark is waiting; one at
 * or before it was extracted and named nothing, because only an item that produced something gets
 * a record.
 */
export function itemExtractionOf(input: {
	readonly policy: ExtractionPolicy;
	readonly record: {
		readonly version: number;
		readonly claims: readonly ClaimView[];
		readonly nodes: readonly NodeView[];
	} | null;
	readonly extractedThrough: number;
	/** The newest `n` when the home gained recall (home migration 11): the backlog's end. */
	readonly recallSince: number;
	/**
	 * The backlog (recall R2): whether the owner has history on, and the lowest `n` it has written
	 * back going down (`recallSince + 1` before any). Absent: off, nothing written back.
	 */
	readonly history?: { readonly on: boolean; readonly through: number };
	readonly n: number;
}): ItemExtraction {
	const { policy, record, extractedThrough, recallSince, n } = input;
	if (record) return { state: 'extracted', ...record };
	if (!policy.extract) return { state: 'not_extracted', reason: policy.reason };
	if (n <= recallSince) {
		const history = input.history ?? { on: false, through: recallSince + 1 };
		if (n >= history.through) return { state: 'extracted', version: 0, claims: [], nodes: [] };
		if (history.on) return { state: 'pending', extractedThrough };
		return { state: 'not_extracted', reason: 'backlog' };
	}
	if (n > extractedThrough) return { state: 'pending', extractedThrough };
	return { state: 'extracted', version: 0, claims: [], nodes: [] };
}

/**
 * Where `extracted_through` goes when a batch is written back. It moves only while it stays
 * contiguous: a batch that begins past the next item leaves a gap (an earlier batch was skipped), so
 * the watermark stays before the gap and the lag stays visible. It never moves back, so a batch
 * delivered twice changes nothing.
 */
export function advanceWatermark(
	extractedThrough: number,
	batch: { readonly from: number; readonly to: number }
): number {
	if (batch.from > extractedThrough + 1) return extractedThrough;
	return Math.max(extractedThrough, batch.to);
}

// Reading and validating the extractor's answer.

const isoDate = /^(\d{4})-(\d{2})-(\d{2})$/;
const isoDateTime =
	/^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?$/;

/**
 * An answer's date as epoch ms: an ISO date is midnight UTC; a date-time with no zone is UTC. Null
 * for anything else, and for a day the calendar does not have.
 */
export function recallDateOf(text: string): number | null {
	const date = isoDate.exec(text);
	const dateTime = date ? null : isoDateTime.exec(text);
	const parts = date ?? dateTime;
	if (!parts) return null;
	const [year, month, day] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
	const midnight = Date.UTC(year, month - 1, day);
	const calendar = new Date(midnight);
	if (
		calendar.getUTCFullYear() !== year ||
		calendar.getUTCMonth() !== month - 1 ||
		calendar.getUTCDate() !== day
	) {
		return null;
	}
	if (date) return midnight;
	const ms = Date.parse(dateTime![4] ? text : `${text}Z`);
	return Number.isFinite(ms) ? ms : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Reads the extractor's answer: its text (a bare JSON object, or one in a fenced code block) or an
 * object already parsed. Null unless it has an `items` list of objects, each with a numeric `n`.
 * Only the outline is checked here; every node and claim is checked by `validateExtraction`.
 */
export function parseExtractionAnswer(answer: unknown): ExtractionAnswer | null {
	let parsed = answer;
	if (typeof answer === 'string') {
		const trimmed = answer.trim();
		const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
		const body = fenced ? fenced[1] : trimmed;
		if (!body.startsWith('{')) return null;
		try {
			parsed = JSON.parse(body);
		} catch {
			return null;
		}
	}
	if (!isRecord(parsed) || !Array.isArray(parsed.items)) return null;
	const outlined = parsed.items.every((item) => isRecord(item) && typeof item.n === 'number');
	return outlined ? (parsed as unknown as ExtractionAnswer) : null;
}

function textOf(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	const text = value.trim();
	return text && text.length <= recallRules.textMax ? text : null;
}

function counts<R extends string>(reasons: readonly R[]): Record<R, number> {
	return Object.fromEntries(reasons.map((reason) => [reason, 0])) as Record<R, number>;
}

function listOf(value: unknown): readonly unknown[] {
	return Array.isArray(value) ? value : [];
}

/** A node as the extractor declared it, or null when its key is not `<kind>:<id>`. */
function nodeOf(raw: unknown): NodeDraft | null {
	if (!isRecord(raw) || !isNodeKey(raw.key)) return null;
	const label = textOf(raw.label);
	const names = [label, ...listOf(raw.aliases).map(textOf)];
	return {
		key: raw.key,
		kind: raw.key.slice(0, raw.key.indexOf(':')),
		label,
		aliases: aliasesOf(names)
	};
}

function aliasesOf(names: readonly (string | null)[]): string[] {
	const aliases = new Set<string>();
	for (const name of names) {
		const alias = name === null ? '' : normaliseAlias(name);
		if (alias && alias.length <= recallRules.textMax) aliases.add(alias);
	}
	return [...aliases].slice(0, recallRules.aliasesPerNode);
}

type Checked = { readonly claim: ClaimDraft } | { readonly dropped: ClaimDropReason };

/**
 * Where a claim's quoted words are in its item: the first place they occur, or, failing that, the
 * first place they occur ignoring case. Models copy words well and count characters badly (the
 * evaluation set, 2026-12-14: up to 45% of counted spans fell outside their item), so a quote wins
 * over a span when an answer has both.
 */
function quotedSpan(quote: unknown, body: string): [number, number] | null {
	if (typeof quote !== 'string' || !quote.trim()) return null;
	let start = body.indexOf(quote);
	if (start < 0) {
		const lower = body.toLowerCase();
		// Lower-casing can change a string's length outside ASCII; only then would indices drift.
		if (lower.length === body.length) start = lower.indexOf(quote.toLowerCase());
	}
	return start < 0 ? null : [start, start + quote.length];
}

/** A counted `[start, end)` that is whole numbers, inside its item, and not only whitespace. */
function countedSpan(span: unknown, body: string): [number, number] | null {
	if (
		!Array.isArray(span) ||
		span.length !== 2 ||
		!Number.isInteger(span[0]) ||
		!Number.isInteger(span[1])
	) {
		return null;
	}
	const [start, end] = span as [number, number];
	if (start < 0 || end > body.length || start >= end || !body.slice(start, end).trim()) return null;
	return [start, end];
}

/** One claim, checked against its item and the nodes it may name, in the order a reason is chosen. */
function claimOf(
	raw: unknown,
	body: string,
	known: ReadonlySet<string>,
	hubs: readonly string[]
): Checked {
	if (!isRecord(raw)) return { dropped: 'shape' };
	const { s, p, o, v, conf, supersedes } = raw;
	const hasObject = o !== undefined && o !== null;
	const hasValue = v !== undefined && v !== null;
	const value = hasValue ? textOf(v) : null;
	if (
		!isNodeKey(s) ||
		typeof p !== 'string' ||
		!predicatePattern.test(p) ||
		hasObject === hasValue ||
		(hasObject && !isNodeKey(o)) ||
		(hasValue && value === null) ||
		typeof conf !== 'number' ||
		!Number.isFinite(conf)
	) {
		return { dropped: 'shape' };
	}
	let replaces: ClaimDraft['supersedes'] = null;
	if (supersedes !== undefined && supersedes !== null) {
		const old = isRecord(supersedes) ? supersedes : {};
		const oldObject = old.o === undefined || old.o === null ? null : old.o;
		if (
			!isNodeKey(old.s) ||
			typeof old.p !== 'string' ||
			!predicatePattern.test(old.p) ||
			(oldObject !== null && !isNodeKey(oldObject))
		) {
			return { dropped: 'shape' };
		}
		replaces = { subject: old.s, predicate: old.p, object: oldObject };
	}

	const cited = raw.quote !== undefined ? quotedSpan(raw.quote, body) : countedSpan(raw.span, body);
	if (!cited) return { dropped: 'span' };
	const [start, end] = cited;

	const validFrom = typeof raw.from === 'string' ? recallDateOf(raw.from) : null;
	if (validFrom === null) return { dropped: 'date' };
	let validTo: number | null;
	if (raw.to === undefined || raw.to === null) {
		validTo = recallRules.intervalPredicates.includes(p) ? null : validFrom;
	} else {
		validTo = typeof raw.to === 'string' ? recallDateOf(raw.to) : null;
		if (validTo === null || validTo < validFrom) return { dropped: 'date' };
	}

	const object = hasObject ? (o as string) : null;
	if (p === 'mentions' && object !== null && isAlwaysHub(object, hubs)) {
		return { dropped: 'hub_mention' };
	}
	if (!known.has(s) || (object !== null && !known.has(object))) return { dropped: 'unknown_node' };

	return {
		claim: {
			subject: s,
			predicate: p,
			object,
			value,
			validFrom,
			validTo,
			supersedes: replaces,
			span: [start, end],
			confidence: Math.min(100, Math.max(0, Math.round(conf)))
		}
	};
}

/**
 * Checks the extractor's answer against the batch it was given, and keeps only what the home may
 * write. Per item: nodes must be `<kind>:<id>` (an always-hub is left out: it is already known);
 * a claim must be the shape, cite a non-empty span of its own item's body, carry dates that parse,
 * not be a `mentions` of an always-hub, and name only nodes the item declared, the batch's
 * candidates, or the always-hubs. Past the per-item caps the rest are dropped. Everything dropped is
 * counted by reason, for the `recall` meter. An item the answer leaves out named nothing.
 */
export function validateExtraction(batch: ExtractionBatch, answer: unknown): ValidatedExtraction {
	const parsed = parseExtractionAnswer(answer);
	if (!parsed) return { ok: false, reason: 'unreadable' };
	const dropped = { claims: counts(claimDropReasons), nodes: counts(nodeDropReasons) };

	const answered = new Map<number, { nodes: unknown[]; claims: unknown[] }>();
	const inBatch = new Set(batch.items.map((item) => item.n));
	for (const raw of parsed.items as readonly unknown[]) {
		const item = raw as Record<string, unknown>;
		const nodes = [...listOf(item.nodes)];
		const claims = [...listOf(item.claims)];
		const n = item.n as number;
		if (!inBatch.has(n)) {
			dropped.nodes.unknown_item += nodes.length;
			dropped.claims.unknown_item += claims.length;
			continue;
		}
		const entry = answered.get(n) ?? { nodes: [], claims: [] };
		entry.nodes.push(...nodes);
		entry.claims.push(...claims);
		answered.set(n, entry);
	}

	const given = new Set(batch.hubs);
	for (const candidate of batch.candidates) {
		for (const node of candidate.nodes) given.add(node.key);
	}

	const items = batch.items.map((item): ItemWrite => {
		const entry = answered.get(item.n);
		const nodes = new Map<string, NodeDraft>();
		for (const raw of entry?.nodes ?? []) {
			const node = nodeOf(raw);
			if (!node) {
				dropped.nodes.key += 1;
				continue;
			}
			if (isAlwaysHub(node.key, batch.hubs)) continue;
			const same = nodes.get(node.key);
			if (same) {
				nodes.set(node.key, {
					...same,
					label: same.label ?? node.label,
					aliases: aliasesOf([...same.aliases, ...node.aliases])
				});
			} else if (nodes.size < recallRules.nodesPerItem) {
				nodes.set(node.key, node);
			} else {
				dropped.nodes.cap += 1;
			}
		}

		const known = new Set([...given, ...nodes.keys()]);
		const claims: ClaimDraft[] = [];
		for (const raw of entry?.claims ?? []) {
			const checked = claimOf(raw, item.body, known, batch.hubs);
			if ('dropped' in checked) dropped.claims[checked.dropped] += 1;
			else if (claims.length < recallRules.claimsPerItem) claims.push(checked.claim);
			else dropped.claims.cap += 1;
		}

		if (nodes.size === 0 && claims.length === 0) return { n: item.n, found: 'nothing' };
		return { n: item.n, found: 'facts', trust: item.trust, nodes: [...nodes.values()], claims };
	});

	return {
		ok: true,
		write: { from: batch.from, to: batch.to, version: batch.version, items },
		dropped
	};
}

/** Everything validation dropped, claims and nodes: the `recall` meter's single `dropped` double. */
export function droppedCount(dropped: ExtractionDropped): number {
	const sum = (record: Readonly<Record<string, number>>) =>
		Object.values(record).reduce((total, count) => total + count, 0);
	return sum(dropped.claims) + sum(dropped.nodes);
}
