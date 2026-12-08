import { InvalidBirthError } from './errors';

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

/** Addresses the platform itself speaks for. Claimable by no one. */
const reservedHandles = new Set([
	'address',
	'admin',
	'agent',
	'agents',
	'api',
	'genesis',
	'owner',
	'platform',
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
	readonly bornAt: Date;
}

export function addressOf(handle: Handle): AgentAddress {
	return `agent:${handle}`;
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
	if (!name) throw new InvalidBirthError('An agent needs a name.');
	if (name.length > handleRules.nameMax)
		throw new InvalidBirthError(`A name is at most ${handleRules.nameMax} characters.`);
	if (!purpose) throw new InvalidBirthError('An agent needs a purpose.');
	if (purpose.length > handleRules.purposeMax)
		throw new InvalidBirthError(`A purpose is at most ${handleRules.purposeMax} characters.`);

	return { handle, name, purpose };
}
