import type { Action } from './action';
import type { Trust } from './item';
import type { MessageAnswering } from './message';

// A turn answers one turn root (agents stage 6, widened in stage 7): a member's chat message, owner
// mail, or a delivery to an `instruction` hook. The home builds what the turn reads, because it knows
// where each part came from, and so it alone decides whether the turn is tainted (ADR 0005 rule 5b).

export const turnRules = {
	/** Chat messages a turn reads, the message itself included. */
	history: 10,
	/** The newest inbox items that arrived since the previous chat message. */
	inboxItems: 3,
	/** How far back a cold start looks for arrivals still waiting to be handed on. */
	arrivalRecoveryMs: 24 * 60 * 60 * 1000
} as const;

/** The channels a turn can start from. */
export type TurnChannel = 'chat' | 'email' | 'webhook';

/**
 * Who asked: the root's author. Checked again just before an action runs: a member by role, a
 * member's address by verified membership, a hook by not being revoked.
 */
export type Initiator =
	| { readonly kind: 'member'; readonly key: `user:${string}` }
	| { readonly kind: 'address'; readonly key: `person:${string}`; readonly email: string }
	| {
			readonly kind: 'hook';
			readonly key: `hook:${string}`;
			readonly hookId: string;
			readonly revoked: boolean;
	  };

export type TurnPart =
	| { readonly trust: 'instruction'; readonly role: 'system' | 'user'; readonly text: string }
	/** The agent's own earlier reply. Tainted when the turn that wrote it was. */
	| { readonly trust: 'self'; readonly text: string; readonly tainted: boolean }
	| { readonly trust: 'content'; readonly source: string; readonly text: string };

/** What a call to the home wrote, and how big the home is after it. */
export interface HomeMeter {
	readonly rowsWritten: number;
	readonly databaseSize: number;
}

export interface TurnAgent {
	readonly id: string;
	readonly name: string;
	readonly purpose: string;
	readonly organizationId: string;
	readonly jurisdiction: string | null;
}

export interface TurnContext {
	readonly agent: TurnAgent;
	readonly message: {
		readonly id: string;
		/** `user:<id>`, `person:<email>`, or `hook:<hookId>`. */
		readonly author: string;
		readonly receiptId: string;
		readonly trust: Trust;
		readonly channel: TurnChannel;
		/**
		 * When the home stored the root (agents stage 8): where a turn's time to first token is
		 * measured from. Already on the row the home reads.
		 */
		readonly receivedAt: Date;
	};
	readonly initiator: Initiator;
	/** Oldest first; starts with the constitution, and ends with the root (and any quoted part). */
	readonly parts: readonly TurnPart[];
	readonly tainted: boolean;
	/** Already proposed for this message: resume it, don't think again. */
	readonly action: Action | null;
	readonly meter: HomeMeter;
	/**
	 * What the reply will carry as `Message.answering` (agents stage 8): the mail's subject or the
	 * hook's `givenTo`; null for a chat root. A live preview is headed with it before a reply exists.
	 */
	readonly answering: MessageAnswering | null;
	/**
	 * The home had an open live socket when the context was read (agents stage 8). In memory; no
	 * row. False: nobody is watching, and the turn relays no tokens.
	 */
	readonly live: boolean;
	/** Recall R2 (seam 4): set by the home (B) from the owner's settings and the root. */
	readonly recall: {
		/** The owner's recall setting. Off: no recall tools, and reads leave no pointer. */
		readonly on: boolean;
		/**
		 * On, and the root is a member's chat message or an owner's mail: the recall tools and
		 * `read_thread` are offered. Never for a hook's turn (ADR 0005 rule 5c, decision 7).
		 */
		readonly offered: boolean;
	};
}

/** A turn is tainted when it reads content, or a reply a tainted turn wrote. */
export function isTainted(parts: readonly TurnPart[]): boolean {
	return parts.some((part) => part.trust === 'content' || (part.trust === 'self' && part.tainted));
}

/**
 * Stage 6's rule, plus: a webhook root is always tainted, because a hook's words usually relay
 * someone else's (a form, an issue title).
 */
export function turnTaint(root: { readonly channel: string }, parts: readonly TurnPart[]): boolean {
	return root.channel === 'webhook' || isTainted(parts);
}

/** The initiator a root's author names. Null for an author that can never ask for an action. */
export function initiatorOf(author: string, hookRevoked = false): Initiator | null {
	if (author.startsWith('user:')) return { kind: 'member', key: author as `user:${string}` };
	if (author.startsWith('person:')) {
		return {
			kind: 'address',
			key: author as `person:${string}`,
			email: author.slice('person:'.length)
		};
	}
	if (author.startsWith('hook:')) {
		return {
			kind: 'hook',
			key: author as `hook:${string}`,
			hookId: author.slice('hook:'.length),
			revoked: hookRevoked
		};
	}
	return null;
}
