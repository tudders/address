import type { AgentAddress, AgentId } from './agent';
import { InvalidMessageError } from './errors';

// A message is an item in the conversation between an owner and their agent. The owner's message is
// delivered first and interpreted later (purpose.md, principle 3): it is stored, with its receipt,
// before anything thinks about it. The agent's reply is a second message, caused by the first.

export const messageRules = {
	/** Long enough for a pasted email or a paragraph of instructions; short enough to stay a message. */
	bodyMax: 4000,
	/** A UUID fits with room to spare. */
	clientIdMax: 64,
	clientIdDescription: '1–64 letters, digits, hyphens, or underscores (a UUID works).'
} as const;

const clientIdPattern = /^[A-Za-z0-9_-]+$/;

/**
 * Where a message is in its life. An owner's message moves `delivered → thinking → answered |
 * refused | failed`. An agent's reply is stored as `delivered` and never changes.
 */
export const messageStatuses = ['delivered', 'thinking', 'answered', 'refused', 'failed'] as const;
export type MessageStatus = (typeof messageStatuses)[number];

export function isSettled(status: MessageStatus): boolean {
	return status === 'answered' || status === 'refused' || status === 'failed';
}

export interface Message {
	readonly id: string;
	readonly agent: AgentAddress;
	/** Canonical key of who wrote it: `user:<id>` for the owner, `agent:<id>` for a reply. */
	readonly author: string;
	readonly body: string;
	readonly createdAt: Date;
	/** The message this one answers. Null for a message the owner started. */
	readonly causeId: string | null;
	readonly status: MessageStatus;
	/** Why a message was refused or failed, in words to show the owner. Null otherwise. */
	readonly reason: string | null;
	/** The sender's own id for it, used to recognise a retry. Null for an agent's reply. */
	readonly clientId: string | null;
	/**
	 * On the agent's reply to a mail or a webhook (agents stage 7): where the instruction came from.
	 * `label` is the mail's subject (or "(no subject)"), or the hook's `givenTo`. Null otherwise.
	 */
	readonly answering: MessageAnswering | null;
	/**
	 * Where the message's latest change sits in the home's change feed. Opaque. Passing it back as
	 * `after` returns only what was stored or changed since, including this message's own later
	 * status changes.
	 */
	readonly cursor: string;
}

/** Where a reply's instruction came from, when it was not chat. */
export interface MessageAnswering {
	readonly channel: 'email' | 'webhook';
	readonly label: string;
}

export interface MessageDraft {
	readonly body: string;
	readonly clientId: string;
}

export function parseMessageDraft(input: { body: string; clientId: string }): MessageDraft {
	const body = input.body.trim();
	if (!body) throw new InvalidMessageError('A message needs some words.');
	if (body.length > messageRules.bodyMax) {
		throw new InvalidMessageError(`A message is at most ${messageRules.bodyMax} characters.`);
	}
	const clientId = input.clientId;
	if (!clientId || clientId.length > messageRules.clientIdMax || !clientIdPattern.test(clientId)) {
		throw new InvalidMessageError(`A clientId is ${messageRules.clientIdDescription}`);
	}
	return { body, clientId };
}

/** The receipt target for one message in an agent's conversation. */
export function messageTarget(agentId: AgentId, messageId: string): string {
	return `agent:${agentId}/message/${messageId}`;
}

/**
 * What became of a turn: the agent answered, declined (a budget, a rule), or could not finish. A
 * refusal or failure carries a reason for the owner.
 */
export type TurnOutcome =
	| { readonly kind: 'answered'; readonly body: string }
	| { readonly kind: 'refused'; readonly reason: string }
	| { readonly kind: 'failed'; readonly reason: string };
