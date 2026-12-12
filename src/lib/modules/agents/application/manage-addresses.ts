import { AgentsError, HomeUnavailableError, InvalidAddressRequestError } from '../domain/errors';
import { parseIssueRequest, type IssuedAddress } from '../domain/mail-address';
import type { Receipt } from '../domain/receipt';
import type { AgentsDependencies } from './dependencies';
import { keyOf } from './open-home';

// Issuing and revoking an agent's mail addresses (ADR 0007). The agent decides when to give an
// address out; until it can act for itself, its owner does it for it, and the receipt names who.

export interface IssueAddressInput {
	readonly organizationId: string;
	readonly userId: string;
	readonly agentId: string;
	readonly givenTo?: unknown;
	readonly label?: unknown;
	readonly accept?: unknown;
	readonly sender?: unknown;
	readonly until?: unknown;
}

export type IssueAddressResult =
	| { ok: true; value: { address: IssuedAddress; receipt: Receipt } }
	| { ok: false; error: AgentsError };

export interface RevokeAddressInput {
	readonly organizationId: string;
	readonly userId: string;
	readonly agentId: string;
	readonly addressId: string;
}

export type RevokeAddressResult =
	| { ok: true; value: { address: IssuedAddress; receipt: Receipt | null } }
	| { ok: false; error: AgentsError };

function unavailable(error: unknown): { ok: false; error: AgentsError } {
	if (error instanceof AgentsError) return { ok: false, error };
	return {
		ok: false,
		error: new HomeUnavailableError(error instanceof Error ? error.message : String(error))
	};
}

/**
 * Gives out a new address. The route is written before the home records the grant: a route the home
 * never recorded leads nowhere, while a grant with no route would be an address that bounces.
 */
export async function issueAddress(
	deps: AgentsDependencies,
	input: IssueAddressInput
): Promise<IssueAddressResult> {
	let request;
	try {
		request = parseIssueRequest(input);
	} catch (error) {
		if (error instanceof InvalidAddressRequestError) return { ok: false, error };
		throw error;
	}
	try {
		// The profile read is the ownership check, and the local part is made from the agent's name.
		const profile = await deps.homes.profile(keyOf(input));
		const issue = {
			...request,
			id: deps.newId(),
			localPart: deps.newLocalPart(profile.name),
			actor: `user:${input.userId}`,
			at: deps.now()
		};
		await deps.routes.put(issue.localPart, {
			agentId: input.agentId,
			addressId: issue.id,
			jurisdiction: null
		});
		return { ok: true, value: await deps.homes.issueAddress(keyOf(input), issue) };
	} catch (error) {
		return unavailable(error);
	}
}

/** Takes an address back. From that moment the home turns away mail to it, whatever KV says. */
export async function revokeAddress(
	deps: AgentsDependencies,
	input: RevokeAddressInput
): Promise<RevokeAddressResult> {
	try {
		const value = await deps.homes.revokeAddress(keyOf(input), input.addressId, {
			actor: `user:${input.userId}`,
			at: deps.now()
		});
		return { ok: true, value };
	} catch (error) {
		return unavailable(error);
	}
}
