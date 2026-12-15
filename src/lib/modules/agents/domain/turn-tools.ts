import type { Trust } from './item';
import type { Proposal } from './proposal';
import type { Window } from './recall';

// The turn's tools (recall R2, `features/agents/recall/docs/r2-contracts.md`, seam 3): their names,
// the JSON Schemas the model sees, how a native call's arguments are read, and the shapes of their
// answers. Pure, with no import from another module: `ToolShape` is structurally thinking's
// `ToolDefinition`, so composition passes one as the other. Names and arguments change only through
// workstream 0; descriptions are C's to tune.
//
// Web search is not one of these tools: it is the provider's own, offered by `ThinkInput.webSearch`
// on every turn (decision 4), and its sources come back on the thought, not as a tool answer.

export const turnToolRules = {
	/** Recall calls per turn, `read_thread` and invalid calls included (`recallRules.toolCallsPerTurn`). */
	recallCalls: 12,
	/** Model calls per turn that may answer: 12 rounds and the reply. */
	steps: 13,
	/** Rows in one answer (`recallRules.toolRows`). */
	rows: 20,
	/** One answer reading more than this fires the plan's trigger (a meter outcome, not a refusal). */
	rowsReadTrigger: 3_000,
	postsPerRead: 20,
	/** Characters of post text in one `read_thread` answer; the last post is cut, never dropped silently. */
	readTextMax: 12_000,
	/** Characters of a quoted span; longer is cut with `…`. */
	quoteMax: 400,
	tailTextMax: 600,
	/** Characters of one answer's `data`; rows past it are dropped and `truncated` set. */
	dataMax: 8_000,
	placesPerReads: 8,
	topicsPerRead: 2,
	tailTerms: 4,
	/** The longest window a tool takes, in days. */
	windowDays: 400,
	citesPerAction: 8
} as const;

export const recallToolNames = ['resolve', 'claims', 'reads', 'cause', 'tail'] as const;
export type RecallToolName = (typeof recallToolNames)[number];
export const actionToolNames = ['create_forum', 'post'] as const;
export type ActionToolName = (typeof actionToolNames)[number];
export type TurnToolName = RecallToolName | 'read_thread' | ActionToolName;

/** A tool as the model is offered it. Structurally thinking's `ToolDefinition`. */
export interface ToolShape {
	readonly name: TurnToolName;
	readonly description: string;
	readonly parameters: Readonly<Record<string, unknown>>;
}

/**
 * The tools a turn offers, in a fixed order so the prompt's prefix is the same on every turn: recall
 * tools and `read_thread` (only with `recall`), then the actions (always). Workstream C.
 */
export const turnTools: (offer: { readonly recall: boolean }) => readonly ToolShape[] = () => {
	throw new Error('R2: not built (workstream C)');
};

/** A native call, read against its tool's schema. */
export type TurnToolCall =
	| { readonly tool: 'resolve'; readonly name: string }
	| {
			readonly tool: 'claims';
			/** Exactly one of subject and object: a node key. */
			readonly subject: string | null;
			readonly object: string | null;
			readonly predicate: string;
			readonly window: Window | null;
			readonly history: boolean;
	  }
	| {
			readonly tool: 'reads';
			/** Forum node keys (`place:<id>`); at least one of places and topics. */
			readonly places: readonly string[];
			readonly topics: readonly string[];
			readonly window: Window;
	  }
	| { readonly tool: 'cause'; readonly item: string }
	| { readonly tool: 'tail'; readonly terms: readonly string[] }
	| {
			readonly tool: 'read_thread';
			/** `place:<id>` or a label in the organisation. */
			readonly place: string;
			/** Null lists the forum's threads. */
			readonly thread: string | null;
			/** Posts after this version (post sequence); null from the start. */
			readonly after: number | null;
			/** Node keys the read is about, ≤ 2. */
			readonly topics: readonly string[];
			/** A listing's next page. */
			readonly cursor: string | null;
	  }
	/** `create_forum` or `post`, read by `proposalOf` (`proposal.ts`). */
	| { readonly tool: 'action'; readonly proposal: Proposal };

export type RecallCall = Extract<TurnToolCall, { tool: RecallToolName }>;

export type ToolError =
	| 'unknown_tool'
	| 'invalid_arguments'
	| 'limit_reached'
	| 'not_found'
	| 'not_allowed'
	| 'recall_off'
	| 'one_action_only';

export type ToolCallReading =
	| { readonly ok: true; readonly call: TurnToolCall }
	| {
			readonly ok: false;
			readonly error: 'unknown_tool' | 'invalid_arguments';
			readonly message: string;
	  };

/**
 * Parses a native call's name and JSON arguments against its schema. Never throws. Dates are
 * `YYYY-MM-DD` (or an ISO date-time), both ends inclusive, UTC: `Window` is `[from 00:00, the day
 * after to 00:00)`; `to` before `from`, or a span over `windowDays`, is `invalid_arguments`. Node
 * keys match `isNodeKey`; predicates match `^[a-z][a-z-]{0,39}$`. Workstream C.
 */
export const readToolCall: (call: {
	readonly name: string;
	readonly arguments: string;
}) => ToolCallReading = () => {
	throw new Error('R2: not built (workstream C)');
};

// Answers. Every call is answered with one thinking `ToolResultPart`, whose `data` is
// `JSON.stringify(answer.data)` and whose `content` is `answer.content`.

/** A quotation: inline when its words may be sent as data, else the index of a content piece. */
export type Quote = string | { readonly content: number };

/** Text from outside the trust boundary that an answer carries, with its label. */
export interface ContentPiece {
	readonly source: string;
	readonly text: string;
}

export interface SourceRef {
	/** The item's id (what `cause` takes). */
	readonly item: string;
	readonly kind: 'message' | 'mail' | 'webhook' | 'action' | 'reply' | 'read';
	/** ISO. */
	readonly at: string;
	/** 'you' for the agent; else the author key (`user:…`, `person:…`, `hook:…`). */
	readonly by: string;
}

/** What every recall answer says about how current memory is. */
export interface AnswerHeader {
	/** When the newest remembered item arrived (`extracted_through`); null before any. */
	readonly asOf: string | null;
	/** Items arrived and not yet remembered. */
	readonly lag: number;
	readonly truncated: boolean;
}

export interface ResolveRow {
	readonly key: string;
	readonly kind: string;
	readonly label: string | null;
	readonly hub: boolean;
}

export interface ClaimRow {
	readonly id: number;
	readonly subject: string;
	readonly predicate: string;
	readonly object: string | null;
	readonly objectLabel: string | null;
	readonly value: string | null;
	/** ISO. */
	readonly from: string;
	readonly to: string | null;
	readonly current: boolean;
	readonly replacedBy: number | null;
	readonly source: SourceRef;
	readonly quote: Quote;
	readonly confidence: number;
	/** When the subject's name was ambiguous at extraction: the other candidates' keys. */
	readonly candidates?: readonly string[];
}

export interface ReadRow {
	/** The read pointer's id (what `CitedRead.id` is). */
	readonly pointer: number;
	readonly forum: string;
	readonly forumLabel: string | null;
	/** `place:<id>/thread/<id>`. */
	readonly thread: string;
	readonly fromVersion: number;
	readonly version: number;
	readonly readAt: string;
	readonly topics: readonly string[];
	/** With `topics` asked: how many this read shares (rows are ordered by it, then newest). */
	readonly sharedTopics?: number;
}

export interface TailRow {
	readonly item: string;
	readonly kind: SourceRef['kind'];
	readonly at: string;
	readonly by: string;
	readonly subject: string | null;
	readonly text: Quote;
}

export interface ThreadPost {
	readonly seq: number;
	readonly by: string;
	readonly at: string;
	readonly text: Quote;
}

export interface ListedThread {
	readonly id: string;
	readonly title: string;
	readonly by: string;
	readonly lastPostAt: string;
	readonly posts: number;
}

export type ToolData =
	| (AnswerHeader & { readonly tool: 'resolve'; readonly rows: readonly ResolveRow[] })
	| (AnswerHeader & { readonly tool: 'claims'; readonly rows: readonly ClaimRow[] })
	| (AnswerHeader & { readonly tool: 'reads'; readonly rows: readonly ReadRow[] })
	| (AnswerHeader & {
			readonly tool: 'cause';
			readonly item: SourceRef;
			/** The instruction behind it: the turn's root. Null for an item no turn made. */
			readonly askedBy: SourceRef | null;
			readonly reads: readonly ReadRow[];
	  })
	| (AnswerHeader & { readonly tool: 'tail'; readonly rows: readonly TailRow[] })
	| {
			readonly tool: 'read_thread';
			readonly forum: string;
			readonly forumLabel: string | null;
			readonly thread: { readonly id: string; readonly title: string };
			readonly fromVersion: number;
			readonly version: number;
			readonly posts: readonly ThreadPost[];
			readonly more: boolean;
			/** The pointer written; null when recall is off. */
			readonly pointer: number | null;
	  }
	| {
			readonly tool: 'read_thread';
			readonly forum: string;
			readonly forumLabel: string | null;
			readonly threads: readonly ListedThread[];
			readonly cursor: string | null;
	  }
	/** `tool` is null only for `unknown_tool`: a name the agent does not have is never echoed. */
	| { readonly tool: TurnToolName | null; readonly error: ToolError; readonly message: string };

export interface ToolAnswer {
	readonly data: ToolData;
	readonly content: readonly ContentPiece[];
}

/** Where a quoted text came from: what `quoteOf` decides on. */
export interface QuoteSource {
	/** The item's stored trust; a forum post is `content`. */
	readonly trust: Trust;
	/** 'you' for the agent; else the author key (`user:…`, `person:…`, `hook:…`, a post's author). */
	readonly by: string;
	/**
	 * The content piece's label when the quote is not inline: `mail from <address>`, `webhook
	 * <givenTo>`, `message from <author>`, `post by <author> in <forum label>`.
	 */
	readonly label: string;
}

/**
 * The quote rule (ADR 0005 as amended 2026-12-15, decision 3), the one function B and C both use. A
 * quotation is inline (a string, cut to `max` with `…`) only when its source is the agent's own
 * (`self`), or an `instruction` item authored by a member (`user:…`) or an owner's mail
 * (`person:…`). Everything else (a `content` item, anything a hook wrote, every forum post) is
 * appended to `pieces` and referenced by its index. An answer with any piece is tainted.
 * Workstream C.
 */
export const quoteOf: (
	source: QuoteSource,
	text: string,
	pieces: ContentPiece[],
	max?: number
) => Quote = () => {
	throw new Error('R2: not built (workstream C)');
};

/**
 * A reply's text with the web sources its turn drew on, as a short "Sources" list after it, cut to
 * fit the message's length (recall R2, decision 4: the citations ride with the reply). The text
 * unchanged when there are none. Workstream C.
 */
export const withSources: (
	text: string,
	citations: readonly { readonly url: string; readonly title?: string }[]
) => string = () => {
	throw new Error('R2: not built (workstream C)');
};
