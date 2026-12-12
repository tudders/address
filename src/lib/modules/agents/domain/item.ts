import type { AgentAddress, AgentId } from './agent';
import { InvalidInboxQueryError } from './errors';
import { base32Of } from './ids';

// An item is anything that arrived in an agent's home, whatever the channel: a chat message, an
// email, a webhook delivery, a voice transcript. ADR 0004 calls it a **source**: stored once, in the
// home, and the thing every later interpretation points back to.
//
// Arrival is cheap and synchronous (purpose.md, principle 3: deliver first, interpret later). The
// item, its receipt, and its structural edges are written together, with no model call. What an item
// *means* (spans, entities, topics, claims, injection screening) comes later, from the interpret
// seam, and never changes the item.

/** How an item reached the home. Open: a new channel is a new string, not a schema change. */
export const knownChannels = ['chat', 'email', 'webhook', 'voice'] as const;
export type KnownChannel = (typeof knownChannels)[number];
export type Channel = KnownChannel | (string & {});

/**
 * Whether the agent may act on an item. Decided once, on arrival, by `trustOf`, and never changed.
 * `content` is the prompt-injection boundary: it can be read, searched, and quoted, but it is never
 * an instruction, whatever it says. `self` is the agent's own words (ADR 0005, amended in stage 6):
 * shown to a model as its own earlier replies, never an instruction, never content to wrap, and never
 * the root cause of an action.
 */
export const trustLevels = ['instruction', 'content', 'self'] as const;
export type Trust = (typeof trustLevels)[number];

/**
 * What the platform witnessed about who sent an item. `trustOf` reads only this, so the rule is the
 * same for every channel and can be tested without one.
 */
export type ArrivalEvidence =
	/** Chat from a signed-in member of the organisation that owns the agent. */
	| { readonly kind: 'owner-session' }
	/**
	 * An email. `authenticated` is the receiving server's verdict that the From domain is not forged
	 * (DMARC, or SPF and DKIM). `ownerAddresses` are the owners' verified addresses.
	 */
	| {
			readonly kind: 'email';
			readonly from: string;
			readonly authenticated: boolean;
			readonly ownerAddresses: readonly string[];
	  }
	/** A webhook whose signature was checked against the agent's own secret. */
	| { readonly kind: 'hook'; readonly signatureValid: boolean }
	/** A voice transcript. `callerVerified` is the provider's verdict that the number is the owner's. */
	| { readonly kind: 'voice'; readonly callerVerified: boolean }
	/** The agent's own words, e.g. a chat reply. Never an instruction to itself, never content. */
	| { readonly kind: 'self' }
	/** Anything else. */
	| { readonly kind: 'unknown' };

/**
 * Who may instruct an agent (features/agents/NEXT.md): the owner's session, the owner's verified
 * email address on authenticated mail, and the agent's own webhook secret. Everything else is
 * content, never instructions.
 */
export function trustOf(evidence: ArrivalEvidence): Trust {
	switch (evidence.kind) {
		case 'owner-session':
			return 'instruction';
		case 'email': {
			if (!evidence.authenticated) return 'content';
			const from = normaliseEmail(evidence.from);
			return from && evidence.ownerAddresses.some((owner) => normaliseEmail(owner) === from)
				? 'instruction'
				: 'content';
		}
		case 'hook':
			return evidence.signatureValid ? 'instruction' : 'content';
		case 'voice':
			return evidence.callerVerified ? 'instruction' : 'content';
		case 'self':
			return 'self';
		default:
			return 'content';
	}
}

// Canonical keys. Every node in an agent's recall graph is named by one, so the same person is one
// node whether they emailed, were cc'd, or were mentioned.

/** Lower-cased and trimmed; null when it isn't shaped like an address. */
export function normaliseEmail(value: string): string | null {
	const email = value.trim().toLowerCase();
	return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email) ? email : null;
}

export function personKey(email: string): string {
	return `person:${normaliseEmail(email) ?? email.trim().toLowerCase()}`;
}

const hookSourcePattern = /^[a-z0-9][a-z0-9._-]{0,39}$/;

/** A webhook sender names itself; anything that isn't a short slug is `default`. */
export function hookKey(source: string | null | undefined): string {
	const slug = source?.trim().toLowerCase();
	return `hook:${slug && hookSourcePattern.test(slug) ? slug : 'default'}`;
}

export function phoneKey(e164: string): string {
	return `phone:${e164.replace(/[^\d+]/g, '')}`;
}

/** The owner's conversation with their agent is one locale. */
export const chatLocale = 'chat:owner';

export function callLocale(callId: string): string {
	return `call:${callId}`;
}

/**
 * The id of an item that arrived with a sender's id for it (a chat `clientId`, a `Message-ID`, a
 * webhook delivery id): the first 130 bits of SHA-256 over the author, a NUL, and that id, as 26
 * base32 characters, the shape of every other id. A redelivery computes the same id, so the item's
 * own id index is the duplicate check (agents stage 9). The author is inside the hash, so two
 * senders' ids never collide. Not time-ordered: nothing sorts items by id.
 */
export async function itemIdOf(author: string, externalId: string): Promise<string> {
	const digest = await crypto.subtle.digest(
		'SHA-256',
		new TextEncoder().encode(`${author}\u0000${externalId}`)
	);
	return base32Of(new Uint8Array(digest, 0, 17), 26);
}

/** An item's node in the graph, so an edge can point at another item. */
export function itemKey(id: string): string {
	return `item:${id}`;
}

/**
 * Structural edge kinds: exact, written on arrival from headers, ids, and recipients, with no model
 * call (ADR 0004). Open like channels.
 */
export const edgeKinds = [
	'from',
	'in-locale',
	'caused-by',
	'reply-to',
	'sent-to',
	'mentions',
	'via'
] as const;
export type EdgeKind = (typeof edgeKinds)[number] | (string & {});

/** A directed edge from one canonical key to another, and the item it was read from. */
export interface Edge {
	readonly from: string;
	readonly kind: EdgeKind;
	readonly to: string;
	readonly itemId: string;
	readonly createdAt: Date;
}

/** An edge an arrival adds beyond what the item's own columns say (author, locale, cause). */
export interface EdgeDraft {
	readonly kind: EdgeKind;
	readonly to: string;
}

/**
 * One canonical node, written the first time it is seen and again only when its label changes.
 * `lastSeen` and `items` are read from the items that name it, not stored (agents stage 9).
 */
export interface Entity {
	readonly key: string;
	/** A display name when the channel gave one, e.g. "Bob Smith" from an email header. */
	readonly label: string | null;
	readonly firstSeen: Date;
	readonly lastSeen: Date;
	/**
	 * How many items touched it: as author, locale, recipient, mention, or path. Exact up to
	 * `inboxRules.entityItemsCounted`; one more than that means "more than that" ("100+").
	 */
	readonly items: number;
}

/** A file that came with an item. The bytes are in R2 under `key`, never inline. */
export interface Attachment {
	readonly key: string;
	readonly name: string | null;
	readonly type: string;
	readonly size: number;
}

export interface Item {
	readonly id: string;
	readonly agent: AgentAddress;
	readonly channel: Channel;
	/**
	 * The thread or conversation it belongs to: `chat:owner`, `email:<root id>`, `hook:<hookId>` (the
	 * legacy hook: `hook:<source>`).
	 */
	readonly locale: string;
	/** Canonical key of who sent it: `user:<id>`, `person:<email>`, `hook:<source>`, … */
	readonly author: string;
	readonly trust: Trust;
	readonly subject: string | null;
	readonly body: string;
	readonly contentHash: string;
	/** The sender's own id for it (clientId, Message-ID, delivery id), or its content hash. */
	readonly externalId: string | null;
	readonly attachments: readonly Attachment[];
	/** What the channel said about it that isn't body: headers, event type, envelope. */
	readonly meta: Readonly<Record<string, unknown>> | null;
	readonly receivedAt: Date;
	/** The item this one answers, in the same home. */
	readonly causeId: string | null;
	/**
	 * Turn roots only: where an owner's chat message, or an arrival that starts a turn (owner mail, a
	 * delivery to an `instruction` hook, stage 7), is. `refused` with a reason for a delivery over its
	 * hook's daily cap. Null for every other item.
	 */
	readonly status: string | null;
	readonly reason: string | null;
	readonly receiptId: string;
}

/** A part of a search snippet: `hit` marks the words that matched. */
export interface SnippetPart {
	readonly text: string;
	readonly hit: boolean;
}

/** An item as a list shows it: no full body or metadata, a preview, and the matching snippet. */
export interface InboxEntry extends Omit<Item, 'body' | 'meta'> {
	readonly preview: string;
	readonly snippet: readonly SnippetPart[] | null;
}

/** Everything an arrival brings, after the channel has been read and trust decided. */
export interface ItemDraft {
	readonly channel: Channel;
	readonly locale: string;
	readonly author: string;
	/** Display name for the author's node, when the channel gives one. */
	readonly authorLabel?: string | null;
	readonly trust: Trust;
	readonly subject: string | null;
	readonly body: string;
	/** `sha256:<hex>` of the normalised source: the raw email, the raw payload, the body. */
	readonly contentHash: string;
	/** The sender's id. Null means "use the content hash", so a resend of the same bytes is one item. */
	readonly externalId: string | null;
	readonly attachments: readonly Attachment[];
	readonly meta: Readonly<Record<string, unknown>> | null;
	readonly edges: readonly EdgeDraft[];
	/** Labels for edge targets, e.g. cc'd people's names. */
	readonly labels?: Readonly<Record<string, string>>;
}

export const inboxRules = {
	/** Longest search query, in characters. */
	queryMax: 200,
	/** At most this many terms are searched; the rest are ignored. */
	queryTerms: 12,
	/** Characters of body a list entry previews. */
	previewMax: 280,
	/** A body longer than this is cut, and `meta.truncated` says so. */
	bodyMax: 200_000,
	/** Explicit edges recorded per item; an email to 500 people records the first ones. */
	edgesMax: 50,
	/** Items a thread or a "caused" list shows in an item view. */
	relatedMax: 20,
	/**
	 * An entity's item count is exact up to this many; past it the count stops at one more, which
	 * reads as "100+". Counting further would walk every item that ever named it (scan-budget.md).
	 */
	entityItemsCounted: 100,
	/**
	 * Rows a filtered inbox page reads at most: a channel filter reads this many of the newest items
	 * (below the cursor), and a search within a sender or a thread this many of theirs. A page that
	 * found fewer than it shows still has a cursor, so paging goes on past them (scan-budget.md).
	 */
	pageReadMax: 1000
} as const;

/** The receipt target for an item that arrived in an agent's inbox. Chat keeps `message/<id>`. */
export function inboxTarget(agentId: AgentId, itemId: string): string {
	return `agent:${agentId}/inbox/${itemId}`;
}

export function previewOf(body: string): string {
	const flat = body.replace(/\s+/g, ' ').trim();
	return flat.length > inboxRules.previewMax
		? `${flat.slice(0, inboxRules.previewMax - 1)}…`
		: flat;
}

/**
 * Canonical keys an item names outright: agent and place addresses written as such, and email
 * addresses. Exact strings, not interpretation: deciding that "Bob" means `person:bob@x` is the
 * extraction pipeline's job.
 */
export function mentionsIn(text: string): string[] {
	const found = new Set<string>();
	// An agent is its id (ADR 0007): 26 base32 characters, starting with a digit, so it needs its
	// own pattern. A place is its id, a UUID (stage 6); older text may still name it by its label.
	for (const match of text.matchAll(/\bagent:([0-9a-hjkmnp-tv-z]{26})\b/g)) {
		found.add(`agent:${match[1]}`);
	}
	for (const match of text.matchAll(
		/\bplace:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[a-z][a-z0-9-]{1,63})\b/g
	)) {
		found.add(`place:${match[1]}`);
	}
	for (const match of text.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)) {
		const email = normaliseEmail(match[0]);
		if (email) found.add(`person:${email}`);
	}
	return [...found];
}

export interface InboxQuery {
	/** Words to find, all of them, the last as a prefix. Null lists everything. */
	readonly q: string | null;
	readonly channel: string | null;
	readonly author: string | null;
	readonly locale: string | null;
	readonly before: string | null;
	readonly limit: number;
}

const keyPattern = /^[a-z][a-z0-9-]*:\S{1,320}$/;

/** Checks an inbox query's filters. Throws `InvalidInboxQueryError` in the product's words. */
export function parseInboxQuery(input: {
	q?: string | null;
	channel?: string | null;
	author?: string | null;
	locale?: string | null;
	before?: string | null;
	limit: number;
}): InboxQuery {
	const q = input.q?.trim() || null;
	if (q && q.length > inboxRules.queryMax) {
		throw new InvalidInboxQueryError(`A search is at most ${inboxRules.queryMax} characters.`);
	}
	if (q && ftsQueryOf(q) === null) {
		throw new InvalidInboxQueryError('A search needs at least one letter or digit.');
	}
	const channel = input.channel?.trim() || null;
	if (channel && !/^[a-z][a-z0-9-]{0,31}$/.test(channel)) {
		throw new InvalidInboxQueryError('A channel is a lowercase word, like chat or email.');
	}
	const author = input.author?.trim() || null;
	if (author && !keyPattern.test(author)) {
		throw new InvalidInboxQueryError(
			'An author is a canonical key, like person:bob@example.com or hook:github.'
		);
	}
	const locale = input.locale?.trim() || null;
	if (locale && !keyPattern.test(locale)) {
		throw new InvalidInboxQueryError('A locale is a canonical key, like chat:owner or email:<id>.');
	}
	return {
		q,
		channel,
		author: author?.startsWith('person:') ? personKey(author.slice('person:'.length)) : author,
		locale,
		before: input.before || null,
		limit: input.limit
	};
}

/**
 * Turns what a person typed into an FTS5 query that can't be a syntax error or an operator: each
 * word becomes a quoted phrase, all must match, and the last matches as a prefix so results follow
 * typing. Without `prefix` every term is exact: a search within one sender or thread probes FTS5
 * once per item, and a prefix probe loads the term's whole doclist each time (scan-budget.md). Null
 * when nothing searchable is left.
 */
export function ftsQueryOf(q: string, { prefix = true }: { prefix?: boolean } = {}): string | null {
	const terms = q
		.split(/[^\p{L}\p{N}_]+/u)
		.filter(Boolean)
		.slice(0, inboxRules.queryTerms);
	if (terms.length === 0) return null;
	const last = terms.length - 1;
	return terms.map((term, index) => `"${term}"${prefix && index === last ? '*' : ''}`).join(' ');
}
