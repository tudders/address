import type { Page } from '$lib/shared/keyset-cursor';
import type { AgentAmendment, AgentProfile, HomeOwner } from '../domain/agent';
import type { ApprovalDecision, ApprovalStatus, ApprovalView, Resolved } from '../domain/approval';
import type { Edge, Entity, InboxEntry, InboxQuery, Item, ItemDraft, Trust } from '../domain/item';
import type { IssueRequest, IssuedAddress } from '../domain/mail-address';
import type { Message, MessageDraft } from '../domain/message';
import type { Receipt } from '../domain/receipt';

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

/** An item arriving on any channel but chat (chat arrives through `post`, which also starts a turn). */
export interface HomeArrival {
	readonly draft: ItemDraft;
	readonly at: Date;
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
}

/** What mail to an issued address needs from the home before anything is stored. */
export interface Admission {
	readonly address: IssuedAddress;
	/** The home's owner, whose members' addresses may instruct it. */
	readonly organizationId: string;
	/** The arrival this message already made, when the caller named it and it did. */
	readonly earlier: Arrived | null;
}

/** The agent's webhook signing secret. Only its owner and its home ever see it. */
export interface HookSecret {
	readonly secret: string;
	readonly createdAt: Date;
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
	 * a later cursor.
	 */
	messages(key: HomeKey, after: string | null, limit: number): Promise<Page<Message>>;
	/**
	 * Stores an item that arrived by email, webhook, voice, or any channel but chat: the item once,
	 * its `post` receipt, its entities, and its structural edges, in one transaction, with no model
	 * call. A redelivery returns the first arrival with `duplicate: true`.
	 */
	arrive(agentId: string, arrival: HomeArrival): Promise<Arrived>;
	/** Every channel, newest first, filtered and searched. One page at a time. */
	inbox(key: HomeKey, query: InboxQuery): Promise<Page<InboxEntry>>;
	/** Null when the home holds no item with that id. */
	item(key: HomeKey, itemId: string): Promise<ItemView | null>;
	/** For the owner's eyes. Null until the owner makes one. */
	hookSecret(key: HomeKey): Promise<HookSecret | null>;
	/** For checking a delivery to the agent's webhook. Null until the owner makes one. */
	signingSecret(agentId: string): Promise<HookSecret | null>;
	/** Makes a new secret, replacing any old one at once, and writes an `update` receipt. */
	rotateHookSecret(
		key: HomeKey,
		change: { actor: string; at: Date }
	): Promise<{ hook: HookSecret; receipt: Receipt }>;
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
	 * For mail arriving at an issued address: the address and the home's owner, and, when `seen`
	 * names the message, the arrival it already made. Null when the home issued no address with that
	 * id, or was never born. One call, so a redelivery stops before its body is read or stored.
	 */
	admission(
		agentId: string,
		addressId: string,
		seen?: { readonly author: string; readonly externalId: string }
	): Promise<Admission | null>;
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
}
