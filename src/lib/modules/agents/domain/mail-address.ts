import type { AgentId } from './agent';
import { InvalidAddressRequestError } from './errors';
import { randomToken, systemRandom, type RandomBytes } from './ids';
import { normaliseEmail } from './item';

// An agent's mail addresses are things it gives out, one per purpose, and can take back (ADR 0007).
// The agent's id is never a mail address: mail reaches an agent only at an address it issued, so
// nothing can be mailed by guessing, and a leaked address shows who leaked it and is revoked alone.
// An address explains where mail came from; it never makes mail an instruction (ADR 0005).

export const mailAddressRules = {
	/** Characters of the readable prefix taken from the agent's name. Decoration only. */
	prefixMax: 24,
	/** 16 base32 characters: 80 random bits, unique at any scale without a check. */
	randomChars: 16,
	givenToMax: 200,
	labelMax: 120
} as const;

/** Who may write to an address: anyone who has it, or only the one sender it was given to. */
export type MailPolicy =
	{ readonly accept: 'anyone' } | { readonly accept: 'sender'; readonly sender: string };

export interface IssuedAddress {
	readonly id: string;
	/** Everything before the `@`, e.g. `scout.3kq9m2v7x4t8w1hc`. */
	readonly localPart: string;
	/** Who or what it was given to, as the agent described it: `user:<id>`, `list:gardening`, a name. */
	readonly givenTo: string;
	readonly label: string | null;
	readonly policy: MailPolicy;
	/** After this, mail to the address is turned away. Null: no end. */
	readonly until: Date | null;
	readonly issuedAt: Date;
	readonly revokedAt: Date | null;
}

/** What issuing needs, checked. The local part is made by `localPartFor`, never chosen. */
export interface IssueRequest {
	readonly givenTo: string;
	readonly label: string | null;
	readonly policy: MailPolicy;
	readonly until: Date | null;
}

/** Why mail to an issued address was turned away. */
export type MailRefusal = 'revoked' | 'expired' | 'sender';

/** The canonical key of one issued address, the target of its `grant` and `revoke` receipts. */
export function addressTarget(agentId: AgentId, addressId: string): string {
	return `agent:${agentId}/address/${addressId}`;
}

/** The readable prefix: the name lowercased to letters, digits, and single hyphens. */
function prefixOf(name: string): string {
	const slug = name
		.normalize('NFKD')
		.replace(/[̀-ͯ]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, mailAddressRules.prefixMax)
		.replace(/-+$/, '');
	return slug || 'agent';
}

/** A fresh local part for an agent called `name`: `<prefix>.<16 random characters>`. */
export function localPartFor(name: string, random: RandomBytes = systemRandom): string {
	return `${prefixOf(name)}.${randomToken(mailAddressRules.randomChars, random)}`;
}

/** The address the owner keeps as a contact, issued at birth. Anyone may write to it. */
export function ownerAddressRequest(userId: string): IssueRequest {
	return { givenTo: `user:${userId}`, label: 'Owner', policy: { accept: 'anyone' }, until: null };
}

export function parseIssueRequest(input: {
	givenTo?: unknown;
	label?: unknown;
	accept?: unknown;
	sender?: unknown;
	until?: unknown;
}): IssueRequest {
	const fail = (message: string) => new InvalidAddressRequestError(message);
	const givenTo = typeof input.givenTo === 'string' ? input.givenTo.trim() : '';
	if (!givenTo) throw fail('Say who or what the address is for, in givenTo.');
	if (givenTo.length > mailAddressRules.givenToMax)
		throw fail(`givenTo is at most ${mailAddressRules.givenToMax} characters.`);

	const label = typeof input.label === 'string' && input.label.trim() ? input.label.trim() : null;
	if (label && label.length > mailAddressRules.labelMax)
		throw fail(`A label is at most ${mailAddressRules.labelMax} characters.`);

	const accept = input.accept ?? 'anyone';
	let policy: MailPolicy;
	if (accept === 'anyone') policy = { accept: 'anyone' };
	else if (accept === 'sender') {
		const sender = typeof input.sender === 'string' ? normaliseEmail(input.sender) : null;
		if (!sender) throw fail('An address for one sender needs that sender, as an email address.');
		policy = { accept: 'sender', sender };
	} else throw fail('accept is "anyone" or "sender".');

	let until: Date | null = null;
	if (input.until !== undefined && input.until !== null && input.until !== '') {
		until = new Date(String(input.until));
		if (Number.isNaN(until.getTime())) throw fail('until is a date, e.g. 2027-01-31.');
	}
	return { givenTo, label, policy, until };
}

/**
 * Whether mail from `sender` may arrive at `address` at `at`. Asked on every arrival. An address for
 * one sender takes only mail the receiving server vouched for (`authenticated`): a `From` header
 * alone is a claim anyone can write (agents stage 5).
 */
export function admits(
	address: IssuedAddress,
	sender: string | null,
	at: Date,
	authenticated: boolean
): { ok: true } | { ok: false; reason: MailRefusal } {
	if (address.revokedAt && address.revokedAt <= at) return { ok: false, reason: 'revoked' };
	if (address.until && address.until <= at) return { ok: false, reason: 'expired' };
	if (address.policy.accept === 'sender') {
		const from = sender ? normaliseEmail(sender) : null;
		if (!authenticated || from !== address.policy.sender) return { ok: false, reason: 'sender' };
	}
	return { ok: true };
}
