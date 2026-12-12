import type { Action } from './action';
import type { Trust } from './item';

// A turn is one member's chat message being answered (agents stage 6). The home builds what the
// turn reads, because it knows where each part came from, and so it alone decides whether the turn is
// tainted (ADR 0005 rule 5b).

export const turnRules = {
	/** Chat messages a turn reads, the message itself included. */
	history: 10,
	/** The newest inbox items that arrived since the previous chat message. */
	inboxItems: 3
} as const;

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
		readonly author: `user:${string}`;
		readonly receiptId: string;
		readonly trust: Trust;
	};
	/** Oldest first; starts with the constitution and ends with the message. */
	readonly parts: readonly TurnPart[];
	readonly tainted: boolean;
	/** Already proposed for this message: resume it, don't think again. */
	readonly action: Action | null;
	readonly meter: HomeMeter;
}

/** A turn is tainted when it reads content, or a reply a tainted turn wrote. */
export function isTainted(parts: readonly TurnPart[]): boolean {
	return parts.some((part) => part.trust === 'content' || (part.trust === 'self' && part.tainted));
}
