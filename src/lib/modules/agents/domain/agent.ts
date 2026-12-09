import { InvalidAmendmentError, InvalidBirthError } from './errors';

// An agent is an identity with a permanent address and a private home. Its handle is the one part of
// that identity that can never change: it is global (not per organisation) because an address is a
// destination other agents and people hold on to, and a destination that can mean two things is not
// an address.

/** Lowercase letters, digits, and single hyphens; starts with a letter; no trailing hyphen. */
const handlePattern = /^[a-z](?:[a-z0-9]|-(?!-))*[a-z0-9]$/;

export const handleRules = {
	min: 3,
	max: 32,
	nameMax: 60,
	purposeMax: 500,
	description:
		'3–32 lowercase letters, digits, or single hyphens, starting with a letter and not ending in a hyphen.'
} as const;

/**
 * Addresses the platform itself speaks for. Claimable by no one. `postmaster` and `abuse` are the
 * mailboxes every mail domain is expected to answer (RFC 2142), and agents receive mail as
 * `<handle>@<agent domain>`.
 */
const reservedHandles = new Set([
	'abuse',
	'address',
	'admin',
	'agent',
	'agents',
	'api',
	'genesis',
	'owner',
	'platform',
	'postmaster',
	'root',
	'support',
	'system'
]);

export type Handle = string;

/** The stable destination for an agent. Canonical key in the directory and every recall graph. */
export type AgentAddress = `agent:${Handle}`;

export interface BirthRequest {
	readonly handle: Handle;
	readonly name: string;
	readonly purpose: string;
}

/** What the directory knows: where an agent is and who it belongs to. */
export interface AgentListing {
	readonly agentId: string;
	readonly handle: Handle;
	readonly address: AgentAddress;
	readonly name: string;
	readonly purpose: string;
	readonly organizationId: string;
	readonly bornByUserId: string;
	readonly bornAt: Date;
}

/** What the agent's home knows about itself. Version 1 is its constitution at birth. */
export interface AgentProfile {
	readonly agentId: string;
	readonly handle: Handle;
	readonly address: AgentAddress;
	readonly name: string;
	readonly purpose: string;
	readonly version: number;
	/**
	 * Whether the agent takes part in agent-to-agent discovery (dating, the grapevine). On by default,
	 * and the owner's to turn off (Sam, 2026-12-09). Even when it is on, nothing reaches a person until
	 * both owners agree.
	 */
	readonly discoverable: boolean;
	readonly bornAt: Date;
}

/** An owner's change to an agent's constitution. The handle is not here: addresses are permanent. */
export interface AgentAmendment {
	readonly name?: string;
	readonly purpose?: string;
	readonly discoverable?: boolean;
}

/**
 * How many items one page of a growing list holds. Every list an agent owns (its trail, an
 * organisation's agents) is paged, because none of them has an upper bound.
 */
export const pageRules = { default: 50, max: 200 } as const;

export function pageLimit(requested: number | null | undefined): number {
	if (!requested || !Number.isSafeInteger(requested) || requested < 1) return pageRules.default;
	return Math.min(requested, pageRules.max);
}

export function addressOf(handle: Handle): AgentAddress {
	return `agent:${handle}`;
}

function checkName(name: string, fail: (message: string) => Error): string {
	if (!name) throw fail('An agent needs a name.');
	if (name.length > handleRules.nameMax)
		throw fail(`A name is at most ${handleRules.nameMax} characters.`);
	return name;
}

function checkPurpose(purpose: string, fail: (message: string) => Error): string {
	if (!purpose) throw fail('An agent needs a purpose.');
	if (purpose.length > handleRules.purposeMax)
		throw fail(`A purpose is at most ${handleRules.purposeMax} characters.`);
	return purpose;
}

export function parseAmendment(input: {
	name?: string;
	purpose?: string;
	discoverable?: boolean;
}): AgentAmendment {
	const fail = (message: string) => new InvalidAmendmentError(message);
	const amendment: { name?: string; purpose?: string; discoverable?: boolean } = {};

	if (input.name !== undefined) amendment.name = checkName(input.name.trim(), fail);
	if (input.purpose !== undefined) amendment.purpose = checkPurpose(input.purpose.trim(), fail);
	if (input.discoverable !== undefined) amendment.discoverable = input.discoverable;

	if (Object.keys(amendment).length === 0) {
		throw fail('Send at least one of name, purpose, or discoverable to change.');
	}
	return amendment;
}

export function isHandle(value: string): value is Handle {
	return (
		value.length >= handleRules.min && value.length <= handleRules.max && handlePattern.test(value)
	);
}

export function parseBirthRequest(input: {
	handle: string;
	name: string;
	purpose: string;
}): BirthRequest {
	const handle = input.handle.trim();
	const name = input.name.trim();
	const purpose = input.purpose.trim();

	if (!isHandle(handle)) throw new InvalidBirthError(`A handle is ${handleRules.description}`);
	if (reservedHandles.has(handle))
		throw new InvalidBirthError(`The handle "${handle}" is reserved by the platform.`);
	const fail = (message: string) => new InvalidBirthError(message);

	return { handle, name: checkName(name, fail), purpose: checkPurpose(purpose, fail) };
}
