import { InvalidAmendmentError, InvalidBirthError } from './errors';
import { messageRules } from './message';

// An agent is an identity with a permanent address and a private home (ADR 0007). Its identity is
// an id, made at birth with no coordination and never changed. Its name is a label anyone may share.
// How it is reached by mail is a separate thing: addresses it issues, one per purpose
// (`mail-address.ts`). Nothing about an agent is a scarce, human-chosen name.

export { isAgentId, newAgentId } from './ids';

export const agentRules = {
	nameMax: 60,
	purposeMax: 500,
	/** How many agents one organisation may birth, for now ("5 per account", behavioural examples). */
	perOrganisation: 5
} as const;

/**
 * Where an agent's home and data live. Fixed when the home is created and never changed, because a
 * Durable Object cannot move between jurisdictions. Null is no jurisdiction: every agent today.
 */
export type Jurisdiction = 'eu' | 'fedramp' | null;

/** Who an agent belongs to, as its home records it. */
export interface HomeOwner {
	readonly organizationId: string;
	/** Canonical key of who birthed it, `user:<id>`. */
	readonly bornBy: string;
	readonly jurisdiction: Jurisdiction;
}

/** 26 lowercase base32 characters (`ids.ts`). */
export type AgentId = string;

/** The stable destination for an agent. Canonical key in the directory and every recall graph. */
export type AgentAddress = `agent:${AgentId}`;

export interface BirthRequest {
	readonly name: string;
	readonly purpose: string;
	/**
	 * The caller's id for this birth, so a retry after a lost response finds the same agent (stage
	 * 6). Shaped like a message's `clientId`. Null: every request is a new birth.
	 */
	readonly clientId: string | null;
}

/** What the directory knows: where an agent is and who it belongs to. */
export interface AgentListing {
	readonly agentId: AgentId;
	readonly address: AgentAddress;
	readonly name: string;
	readonly purpose: string;
	readonly organizationId: string;
	readonly bornByUserId: string;
	readonly jurisdiction: Jurisdiction;
	readonly bornAt: Date;
}

/** What the agent's home knows about itself. Version 1 is its constitution at birth. */
export interface AgentProfile {
	readonly agentId: AgentId;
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

/** An owner's change to an agent's constitution. The id is not here: identity is permanent. */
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

export function addressOf(agentId: AgentId): AgentAddress {
	return `agent:${agentId}`;
}

function checkName(name: string, fail: (message: string) => Error): string {
	if (!name) throw fail('An agent needs a name.');
	if (name.length > agentRules.nameMax)
		throw fail(`A name is at most ${agentRules.nameMax} characters.`);
	return name;
}

function checkPurpose(purpose: string, fail: (message: string) => Error): string {
	if (!purpose) throw fail('An agent needs a purpose.');
	if (purpose.length > agentRules.purposeMax)
		throw fail(`A purpose is at most ${agentRules.purposeMax} characters.`);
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

const clientIdPattern = /^[A-Za-z0-9_-]+$/;

export function parseBirthRequest(input: {
	name: string;
	purpose: string;
	clientId?: string | null;
}): BirthRequest {
	const fail = (message: string) => new InvalidBirthError(message);
	const clientId = input.clientId ?? null;
	if (
		clientId !== null &&
		(!clientId || clientId.length > messageRules.clientIdMax || !clientIdPattern.test(clientId))
	) {
		throw fail(`A clientId is ${messageRules.clientIdDescription}`);
	}
	return {
		name: checkName(input.name.trim(), fail),
		purpose: checkPurpose(input.purpose.trim(), fail),
		clientId
	};
}

/**
 * The hashed content of a profile version: what the agent is, not when or by whom. The birth
 * receipt's hash is of this, so a retried birth can be told from a changed one.
 */
export function constitutionOf(
	profile: Pick<AgentProfile, 'name' | 'purpose'> & { discoverable?: boolean }
): string {
	return JSON.stringify({
		name: profile.name,
		purpose: profile.purpose,
		...(profile.discoverable === undefined ? {} : { discoverable: profile.discoverable })
	});
}
