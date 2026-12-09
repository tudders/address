import type { Page } from '$lib/shared/keyset-cursor';
import type { AgentAmendment, AgentProfile } from '../domain/agent';
import type { Edge, Entity, InboxEntry, InboxQuery, Item, ItemDraft, Trust } from '../domain/item';
import type { IssueRequest, IssuedAddress } from '../domain/mail-address';
import type { Message, MessageDraft } from '../domain/message';
import type { Receipt } from '../domain/receipt';

export interface HomeBirth {
	readonly agentId: string;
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

/** Every agent's private home. One per agent, addressed by agent id. */
export interface AgentHomes {
	/**
	 * Opens the home and records the birth receipt. Idempotent: a repeated birth of the same agent
	 * returns the original receipt rather than writing a second one.
	 */
	birth(birth: HomeBirth): Promise<Receipt>;
	profile(agentId: string): Promise<AgentProfile | null>;
	/**
	 * Changes the profile, bumps its version, and writes an `update` receipt, all in one transaction.
	 * The home owns getting the change into the directory. The caller doesn't, so a crash between
	 * the two stores can't leave the directory stale for ever.
	 */
	amend(
		agentId: string,
		amendment: HomeAmendment
	): Promise<{ profile: AgentProfile; receipt: Receipt }>;
	/**
	 * Stores a message in the agent's conversation with its receipt, and hands it on to be answered.
	 * Delivery never waits for the answer. Throws `ClientIdConflictError` when the author already
	 * used `clientId` for a different body.
	 */
	post(agentId: string, post: HomePost): Promise<Posted>;
	/**
	 * The conversation's change feed, oldest change first: every message stored or changed after the
	 * `after` cursor (from the start when null). A message whose status changes appears again, with
	 * a later cursor.
	 */
	messages(agentId: string, after: string | null, limit: number): Promise<Page<Message>>;
	/**
	 * Stores an item that arrived by email, webhook, voice, or any channel but chat: the item once,
	 * its `post` receipt, its entities, and its structural edges, in one transaction, with no model
	 * call. A redelivery returns the first arrival with `duplicate: true`.
	 */
	arrive(agentId: string, arrival: HomeArrival): Promise<Arrived>;
	/** Every channel, newest first, filtered and searched. One page at a time. */
	inbox(agentId: string, query: InboxQuery): Promise<Page<InboxEntry>>;
	/** Null when the home holds no item with that id. */
	item(agentId: string, itemId: string): Promise<ItemView | null>;
	/** Null until the owner makes one. */
	hookSecret(agentId: string): Promise<HookSecret | null>;
	/** Makes a new secret, replacing any old one at once, and writes an `update` receipt. */
	rotateHookSecret(
		agentId: string,
		change: { actor: string; at: Date }
	): Promise<{ hook: HookSecret; receipt: Receipt }>;
	/** Newest first, one page at a time. */
	trail(agentId: string, cursor: string | null, limit: number): Promise<Page<Receipt>>;
	/** Records an issued address with its `grant` receipt. Idempotent by address id. */
	issueAddress(
		agentId: string,
		issue: AddressIssue
	): Promise<{ address: IssuedAddress; receipt: Receipt }>;
	/** Every address the agent has issued, revoked ones included, newest first. */
	addresses(agentId: string, cursor: string | null, limit: number): Promise<Page<IssuedAddress>>;
	/** Null when the home issued no address with that id. */
	address(agentId: string, addressId: string): Promise<IssuedAddress | null>;
	/**
	 * Revokes an address at once, with its `revoke` receipt. Throws `AddressNotFoundError` when there
	 * is no such address. Revoking twice changes nothing and answers with no new receipt.
	 */
	revokeAddress(
		agentId: string,
		addressId: string,
		change: { actor: string; at: Date }
	): Promise<{ address: IssuedAddress; receipt: Receipt | null }>;
}
