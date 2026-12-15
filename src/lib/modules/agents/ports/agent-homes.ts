import type { Page } from '$lib/shared/keyset-cursor';
import type { AgentAmendment, AgentProfile, HomeOwner } from '../domain/agent';
import type { ApprovalDecision, ApprovalStatus, ApprovalView, Resolved } from '../domain/approval';
import type {
	HookIssueRequest,
	HookRefusal,
	HookScope,
	IssuedHook,
	SignedDelivery
} from '../domain/hook';
import type { Edge, Entity, InboxEntry, InboxQuery, Item, ItemDraft, Trust } from '../domain/item';
import type { LiveViewer } from '../domain/live';
import type { IssueRequest, IssuedAddress, MailRefusal } from '../domain/mail-address';
import type { Message, MessageDraft } from '../domain/message';
import type { Receipt } from '../domain/receipt';
import type {
	ItemExtraction,
	ReadPointerView,
	RecallChange,
	RecallStatus,
	TurnRecall
} from '../domain/recall';

/**
 * An owner-scoped call: which agent, and the caller's organisation. The home checks the organisation
 * against its own record and refuses a mismatch, so no directory read stands between the caller and
 * the home. A mismatch and a home that was never born are the same answer: not found.
 */
export interface HomeKey {
	readonly agentId: string;
	readonly organizationId: string;
}

export interface HomeBirth {
	readonly agentId: string;
	/** Recorded in the home with its birth receipt: whose it is, who made it, where it lives. */
	readonly owner: HomeOwner;
	readonly name: string;
	readonly purpose: string;
	/** Canonical key of who performed the birth, e.g. `user:<id>`. */
	readonly actor: string;
	readonly bornAt: Date;
	/** The address issued to the owner at birth, recorded in the same transaction. */
	readonly ownerAddress: AddressIssue;
}

/** An address the home is to record as issued. Its id and local part are made by the caller. */
export interface AddressIssue extends IssueRequest {
	readonly id: string;
	readonly localPart: string;
	/** Canonical key of who issued it: the agent itself, or its owner, `user:<id>`. */
	readonly actor: string;
	readonly at: Date;
}

export interface HomeAmendment {
	readonly amendment: AgentAmendment;
	/** Canonical key of who made the change, e.g. `user:<id>`. */
	readonly actor: string;
	readonly at: Date;
}

export interface HomePost {
	readonly draft: MessageDraft;
	/** Canonical key of who wrote it, e.g. `user:<id>`. */
	readonly author: string;
	/** Decided by `trustOf` before the home is called. Omitted means `content`, the safe reading. */
	readonly trust?: Trust;
	readonly at: Date;
}

/**
 * An item arriving on any channel but chat (chat arrives through `post`) or a hook (`receiveHook`).
 * An `instruction` email that came `via` an issued address is stored `delivered`, and starts a turn.
 */
export interface HomeArrival {
	readonly draft: ItemDraft;
	readonly at: Date;
	/**
	 * Email only (agents stage 7). The home re-runs `admits(address, sender, at, authenticated)`
	 * inside its transaction, and records the `via` edge to the address. Without it, nothing is
	 * re-checked and the item never starts a turn.
	 */
	readonly via?: {
		readonly addressId: string;
		readonly sender: string | null;
		readonly authenticated: boolean;
	};
}

/**
 * A stored item and its `post` receipt. `duplicate` means the same sender already delivered it (the
 * same external id, or the same content when the sender gives none) and nothing new was written.
 */
export interface Arrived {
	readonly item: Item;
	readonly receipt: Receipt;
	readonly duplicate: boolean;
}

/**
 * One item and the graph around it: who sent it and who else it names (`edges`, `entities`), the
 * thread it came from (`thread`, newest first, this item included), what it answers (`causedBy`),
 * and what it caused (`caused`: items, and receipts caused by its receipt).
 */
export interface ItemView {
	readonly item: Item;
	readonly receipt: Receipt | null;
	readonly edges: readonly Edge[];
	readonly entities: readonly Entity[];
	readonly thread: readonly InboxEntry[];
	readonly causedBy: InboxEntry | null;
	readonly replies: readonly InboxEntry[];
	readonly caused: { readonly items: readonly InboxEntry[]; readonly receipts: readonly Receipt[] };
	/**
	 * What extraction made of it (recall R1): its claims, each with the exact text it came from, and
	 * the nodes it names; or that it is waiting; or why it is not extracted.
	 */
	readonly extraction: ItemExtraction;
	/**
	 * Recall R2: on a reply written by a turn that called a recall tool, what the loop did, its
	 * pointers read by id (point reads); null otherwise.
	 */
	readonly recall: ItemRecall | null;
}

/** A reply's `meta.recall` as the item view shows it (recall R2). */
export type ItemRecall = Omit<TurnRecall, 'reads'> & { readonly reads: readonly ReadPointerView[] };

/** The forums of the recall fixture (recall R2, test only). */
export type FixtureForum = 'general' | 'assignments' | 'help' | 'admin';

/** What `loadRecallFixture` stores (recall R2, test only). */
export interface RecallFixtureOptions {
	/** Place ids of the forums the test created through the places API. */
	readonly forums?: Readonly<Record<FixtureForum, string>>;
	readonly reads?: readonly {
		readonly forum: FixtureForum;
		readonly thread: string;
		readonly version: number;
		readonly topics: readonly string[];
		/** ISO. */
		readonly at: string;
	}[];
	/** Who made the challenge: the agent, as an action citing the `outage` read, or the owner's mail. */
	readonly challengeBy?: 'agent' | 'owner';
	/** Leave the newest n items past `extracted_through`. */
	readonly unextracted?: number;
	/** Store n items at or before `recall_since`. */
	readonly history?: number;
}

export interface LoadedRecallFixture {
	readonly items: number;
	readonly claims: number;
	readonly extractedThrough: number;
}

/** Who sent a mail, and which message it is: what `admit` decides on before the body is read. */
export interface MailSeen {
	/** `person:<email>`. */
	readonly author: string;
	/** The `Message-ID`, or the raw message's content hash when it has none. */
	readonly externalId: string;
	readonly sender: string | null;
	/** The receiving server vouched for the sender (`isSenderAuthenticated`). */
	readonly authenticated: boolean;
	readonly at: Date;
}

/**
 * What mail to an issued address needs from the home before anything is stored (stage 7: the
 * address's `admits` is decided in the home). `earlier` is the arrival this message already made;
 * `newPath` says this address's `via` edge was written for it just now (a second delivery path).
 */
export type Admission =
	| {
			readonly ok: true;
			readonly address: IssuedAddress;
			/** The home's owner, whose members' addresses may instruct it. */
			readonly organizationId: string;
			readonly earlier: Arrived | null;
			readonly newPath: boolean;
	  }
	| { readonly ok: false; readonly reason: MailRefusal };

/** What `arrive` answers: the item, or why the address no longer takes this mail. */
export type ArriveResult = Arrived | { readonly refused: MailRefusal };

/** A delivery to one of the agent's hooks, as the route received it. */
export interface HookDeliveryInput {
	/** Null: the legacy URL, `/hooks/agents/<agentId>`. */
	readonly hookId: string | null;
	readonly delivery: SignedDelivery;
	readonly at: Date;
}

/**
 * What `receiveHook` decided, in one home call. `capped`: stored `refused`, over the hook's daily
 * cap, and starts nothing. A refusal stores nothing.
 */
export type HookReceived =
	| {
			readonly ok: true;
			readonly arrived: Arrived;
			readonly hook: Pick<IssuedHook, 'id' | 'trust' | 'givenTo'>;
			readonly capped: boolean;
	  }
	| { readonly ok: false; readonly reason: HookRefusal };

/**
 * A hook the home is to record as issued: the request with its places resolved to `place:<id>`,
 * and the id and secret made by the caller. It mirrors `AddressIssue`.
 */
export interface HookIssue extends Omit<HookIssueRequest, 'places'> {
	readonly id: string;
	/** `whsec_…`. Stored in the home, returned once, never again. */
	readonly secret: string;
	readonly places: HookScope['places'];
	/** `user:<id>` of the admin. */
	readonly actor: string;
	readonly at: Date;
}

/** A hook as the list shows it: no secret, with what it did today, read from the item index. */
export interface ListedHook extends IssuedHook {
	readonly turnsToday: number;
	readonly lastDeliveryAt: Date | null;
}

/** The legacy hook's secret, for its admin (`GET /api/agents/<id>/hook`). */
export interface LegacyHook {
	readonly secret: string;
	readonly createdAt: Date;
	readonly revokedAt: Date | null;
}

/**
 * A stored message and the `post` receipt written with it. A retry with the same `clientId` from the
 * same author returns the original pair, never a second message or receipt.
 */
export interface Posted {
	readonly message: Message;
	readonly receipt: Receipt;
}

/** What a birth recorded in the home: for telling a birth that threw after committing from a failure. */
export interface BirthRecord {
	readonly profile: AgentProfile;
	readonly receipt: Receipt;
	readonly ownerAddress: IssuedAddress;
}

/** An admin's decision on one approval. */
export interface ApprovalChange {
	readonly decision: ApprovalDecision;
	/** `user:<id>` of the admin. */
	readonly actor: `user:${string}`;
	readonly at: Date;
}

/**
 * A page of the conversation, newest messages first by arrival (agents stage 8). `items` are oldest
 * first, ready to render; `older` is the `before` cursor of the page above (null at the start); and
 * `head` is the change feed's cursor at the moment of the read, to continue from live or with
 * `messages(after)`. All three come from one read, so they agree.
 */
export interface LatestMessages {
	readonly items: readonly Message[];
	readonly older: string | null;
	readonly head: string;
}

/**
 * Every first read of the agent page, from one call to the home (agents stage 8). Each slice is the
 * page its own route answers, `next` included, so a section pages on with the route it already
 * uses. The same for every member: no slice holds a secret (`LegacyHook` is never here).
 */
export interface AgentOpening {
	readonly profile: AgentProfile;
	/** The latest `liveRules.historyDefault` messages. */
	readonly chat: LatestMessages;
	/** Pending, newest first, the first page. */
	readonly approvals: Page<ApprovalView>;
	/** The newest 25, unfiltered. */
	readonly inbox: Page<InboxEntry>;
	readonly addresses: Page<IssuedAddress>;
	/** Newest first, revoked and `legacy` included, with no secret. */
	readonly hooks: Page<ListedHook>;
	readonly trail: Page<Receipt>;
}

/**
 * Every agent's private home. One per agent, addressed by agent id.
 *
 * Calls that take a `HomeKey` are the owner's and throw `AgentNotFoundError` when the home was never
 * born or belongs to another organisation. Calls that take a bare agent id are deliveries addressed
 * to the agent itself (its webhook, its mail, a call) and throw `AgentNotFoundError` only when the
 * home was never born.
 */
export interface AgentHomes {
	/**
	 * Opens the home and records the birth receipt. Idempotent: a repeated birth of the same agent
	 * returns the original receipt rather than writing a second one.
	 */
	birth(birth: HomeBirth): Promise<Receipt>;
	profile(key: HomeKey): Promise<AgentProfile>;
	/**
	 * Changes the profile, bumps its version, and writes an `update` receipt, all in one transaction.
	 * The home owns getting the change into the directory. The caller doesn't, so a crash between
	 * the two stores can't leave the directory stale for ever.
	 */
	amend(
		key: HomeKey,
		amendment: HomeAmendment
	): Promise<{ profile: AgentProfile; receipt: Receipt }>;
	/**
	 * Stores a message in the agent's conversation with its receipt, and hands it on to be answered.
	 * Delivery never waits for the answer. Throws `ClientIdConflictError` when the author already
	 * used `clientId` for a different body.
	 */
	post(key: HomeKey, post: HomePost): Promise<Posted>;
	/**
	 * The conversation's change feed, oldest change first: every message stored or changed after the
	 * `after` cursor (from the start when null). A message whose status changes appears again, with
	 * a later cursor. Throws `InvalidCursorError` for an `after` this conversation never gave out
	 * (unreadable, the wrong kind, another agent's, or ahead of the feed): never a silent replay.
	 */
	messages(key: HomeKey, after: string | null, limit: number): Promise<Page<Message>>;
	/**
	 * The newest messages by arrival, a page at a time (agents stage 8). `before` is a page's `older`
	 * cursor; null reads the newest page. Throws `InvalidCursorError` for a bad `before`.
	 */
	latest(key: HomeKey, before: string | null, limit: number): Promise<LatestMessages>;
	/** Every first read of the agent page, in one call to the home (agents stage 8). */
	opening(key: HomeKey): Promise<AgentOpening>;
	/**
	 * Hands a WebSocket upgrade to the home (agents stage 8). The caller has already checked the
	 * session and read the member row; the home checks ownership, the cursor, and its limits.
	 * Answers the `101` with the client's socket (first frame `ready`), re-wrapped so the caller may
	 * add headers; its `x-live-catch-up` header counts the `message` frames sent after `ready`. A
	 * refusal is a JSON response, `{ error: { code, message } }`, never a throw: `404 not_found`,
	 * `400 invalid_cursor`, or `429 too_many` (`code` is a `LiveCloseReason`), for the caller to turn
	 * into an accepted-and-closed socket.
	 */
	live(
		key: HomeKey,
		viewer: Omit<LiveViewer, 'organizationId'>,
		request: Request
	): Promise<Response>;
	/**
	 * Closes every live socket of a viewer who is no longer a member, by agent id (agents stage 8).
	 * Runs no SQL. An unborn home closes nothing.
	 */
	dropViewer(agentId: string, viewer: `user:${string}`): Promise<{ closed: number }>;
	/**
	 * Stores an item that arrived by email, voice, or any channel but chat and hooks: the item once,
	 * its `post` receipt, its entities, and its structural edges, in one transaction, with no model
	 * call. A redelivery returns the first arrival with `duplicate: true`, and records a new `via`
	 * path. With `via`, the address is checked again first: `{ refused }` stores nothing.
	 */
	arrive(agentId: string, arrival: HomeArrival): Promise<ArriveResult>;
	/**
	 * A delivery to one of the agent's hooks, in one call: find the hook, check the window and the
	 * signature, and store it. Never throws for an unborn agent: that is `hook_not_found`.
	 */
	receiveHook(agentId: string, input: HookDeliveryInput): Promise<HookReceived>;
	/** Every channel, newest first, filtered and searched. One page at a time. */
	inbox(key: HomeKey, query: InboxQuery): Promise<Page<InboxEntry>>;
	/** Null when the home holds no item with that id. */
	item(key: HomeKey, itemId: string): Promise<ItemView | null>;
	/**
	 * Records an issued hook with its `grant` receipt. Idempotent by hook id. The only answer that
	 * ever carries the secret.
	 */
	issueHook(
		key: HomeKey,
		issue: HookIssue
	): Promise<{ hook: IssuedHook; secret: string; receipt: Receipt }>;
	/** Every hook, revoked ones included, newest first, with no secret. */
	hooks(key: HomeKey, cursor: string | null, limit: number): Promise<Page<ListedHook>>;
	/**
	 * Revokes a hook at once, with its `revoke` receipt. Throws `HookNotFoundError` when there is no
	 * such hook. Revoking twice answers with no new receipt. Revoking `legacy` deletes the old secret.
	 */
	revokeHook(
		key: HomeKey,
		hookId: string,
		change: { actor: string; at: Date }
	): Promise<{ hook: IssuedHook; receipt: Receipt | null }>;
	/** The hook migration 9 made from the pre-stage-7 secret. Null when there was none. */
	legacyHook(key: HomeKey): Promise<LegacyHook | null>;
	/** Newest first, one page at a time. */
	trail(key: HomeKey, cursor: string | null, limit: number): Promise<Page<Receipt>>;
	/** Records an issued address with its `grant` receipt. Idempotent by address id. */
	issueAddress(
		key: HomeKey,
		issue: AddressIssue
	): Promise<{ address: IssuedAddress; receipt: Receipt }>;
	/** Every address the agent has issued, revoked ones included, newest first. */
	addresses(key: HomeKey, cursor: string | null, limit: number): Promise<Page<IssuedAddress>>;
	/**
	 * For mail arriving at an issued address: whether the address takes it (`admits`), the address
	 * and the home's owner, and the arrival this message already made. A known message arriving
	 * through a new address records that address's `via` edge, and nothing else. Null when the home
	 * issued no address with that id, or was never born. One call, so a redelivery stops before its
	 * body is read or stored.
	 */
	admit(agentId: string, addressId: string, seen: MailSeen): Promise<Admission | null>;
	/**
	 * Revokes an address at once, with its `revoke` receipt. Throws `AddressNotFoundError` when there
	 * is no such address. Revoking twice changes nothing and answers with no new receipt.
	 */
	revokeAddress(
		key: HomeKey,
		addressId: string,
		change: { actor: string; at: Date }
	): Promise<{ address: IssuedAddress; receipt: Receipt | null }>;
	/** Approvals newest first, optionally of one status, one page at a time (stage 6). */
	approvals(
		key: HomeKey,
		status: ApprovalStatus | null,
		cursor: string | null,
		limit: number
	): Promise<Page<ApprovalView>>;
	/**
	 * Grants or revokes one approval, once, with its receipt. The same decision again answers with the
	 * first. Throws `ApprovalNotFoundError` for no such approval, and `ApprovalConflictError` when it
	 * was already decided the other way.
	 */
	resolveApproval(key: HomeKey, approvalId: string, change: ApprovalChange): Promise<Resolved>;
	/**
	 * What the birth recorded, by agent id: only for birth itself, to tell a home that committed and
	 * then threw from one that never opened. Null when it was never born.
	 */
	birthOf(agentId: string): Promise<BirthRecord | null>;
	/** Recall R2: what the owner decided is remembered, and how far remembering has got. Any member. */
	recallStatus(key: HomeKey): Promise<RecallStatus>;
	/**
	 * Recall R2: an admin's change to the recall settings (the route checks `agent: manage`). One row.
	 * `by` is who changed it (`user:<id>`). Returns the new status.
	 */
	changeRecall(key: HomeKey, change: RecallChange, by: string): Promise<RecallStatus>;
	/**
	 * Recall R2, test only: stores R1's 1,000-item fixture, extended with the forums, the reads, and
	 * the challenge, and writes its extraction back. Refused (throws) unless the home's `APP_ENV` is
	 * `test`.
	 */
	loadRecallFixture(key: HomeKey, options: RecallFixtureOptions): Promise<LoadedRecallFixture>;
}
