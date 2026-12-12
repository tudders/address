import {
	addressOf,
	agentRules,
	constitutionOf,
	parseBirthRequest,
	type AgentListing,
	type BirthRequest
} from '../domain/agent';
import {
	AgentLimitError,
	AgentsError,
	BirthConflictError,
	HomeUnavailableError,
	InvalidBirthError
} from '../domain/errors';
import { ownerAddressRequest, type IssuedAddress } from '../domain/mail-address';
import type { Receipt } from '../domain/receipt';
import { contentHashOf } from './content-hash';
import type { AgentsDependencies } from './dependencies';

export interface BirthAgentInput {
	readonly organizationId: string;
	readonly userId: string;
	readonly name: string;
	readonly purpose: string;
	/** The caller's id for this birth: a retry with it finds the same agent (stage 6). */
	readonly clientId?: string;
}

export type BirthAgentResult =
	| {
			ok: true;
			value: { listing: AgentListing; receipt: Receipt; ownerAddress: IssuedAddress };
	  }
	| { ok: false; error: AgentsError };

type Born = Extract<BirthAgentResult, { ok: true }>['value'];

/**
 * Makes an agent: an id no one has to check (ADR 0007), a listing in the directory, and a home that
 * records its birth and the one mail address it starts with, the one its owner keeps as a contact.
 *
 * Three stores and no transaction between them, so the order is deliberate. The mail route is
 * written first: a route to a home that never opened leads nowhere, because the home decides what it
 * accepts. The listing comes next. If the home's birth throws, the home is asked what it recorded
 * before the listing is released: a home that committed and then threw is a success, so no listing
 * points at nothing and no born agent loses its listing.
 *
 * With a `clientId`, a retry after a lost response finds the agent the first attempt made, even at
 * the organisation's cap (stage 6). A changed name or purpose under the same key is a conflict,
 * judged against the hash on the home's birth receipt.
 */
export async function birthAgent(
	deps: AgentsDependencies,
	input: BirthAgentInput
): Promise<BirthAgentResult> {
	let request;
	try {
		request = parseBirthRequest(input);
	} catch (error) {
		if (error instanceof InvalidBirthError) return { ok: false, error };
		throw error;
	}

	try {
		if (request.clientId) {
			const earlier = await deps.directory.findByBirthKey(input.userId, request.clientId);
			if (earlier) return await retried(deps, input, request, earlier);
		}

		// The cap reads at most `perOrganisation` ids from one index range; no count. Two births
		// racing past it can make a sixth agent. That is accepted while the cap is a soft product rule.
		const existing = await deps.directory.firstInOrganisation(
			input.organizationId,
			agentRules.perOrganisation
		);
		if (existing.length >= agentRules.perOrganisation) {
			return { ok: false, error: new AgentLimitError(agentRules.perOrganisation) };
		}

		const agentId = deps.newAgentId();
		const listing: AgentListing = {
			agentId,
			address: addressOf(agentId),
			name: request.name,
			purpose: request.purpose,
			organizationId: input.organizationId,
			bornByUserId: input.userId,
			// No jurisdiction can be chosen yet; this is where the choice will be made and recorded.
			jurisdiction: null,
			bornAt: deps.now()
		};
		return await open(deps, input, listing, request.clientId);
	} catch (error) {
		if (error instanceof AgentsError) return { ok: false, error };
		throw error;
	}
}

/** Routes the owner's address, lists the agent (unless already listed), and opens its home. */
async function open(
	deps: AgentsDependencies,
	input: BirthAgentInput,
	listing: AgentListing,
	birthKey: string | null,
	listed = false
): Promise<BirthAgentResult> {
	const { agentId, bornAt, jurisdiction } = listing;
	const ownerAddress = {
		...ownerAddressRequest(input.userId),
		id: deps.newId(),
		localPart: deps.newLocalPart(listing.name),
		actor: `user:${input.userId}`,
		at: bornAt
	};

	await deps.routes.put(ownerAddress.localPart, {
		agentId,
		addressId: ownerAddress.id,
		jurisdiction
	});
	if (!listed) {
		const registered = await deps.directory.register({ ...listing, birthKey });
		if (registered === 'exists' && birthKey) {
			// Another attempt with the same key listed its agent first: that one is the birth.
			const earlier = await deps.directory.findByBirthKey(input.userId, birthKey);
			if (earlier && earlier.agentId !== agentId) {
				return retried(deps, input, { ...listing, clientId: birthKey }, earlier);
			}
		}
	}

	try {
		const receipt = await deps.homes.birth({
			agentId,
			owner: {
				organizationId: listing.organizationId,
				bornBy: `user:${input.userId}`,
				jurisdiction
			},
			name: listing.name,
			purpose: listing.purpose,
			actor: `user:${input.userId}`,
			bornAt,
			ownerAddress
		});
		return {
			ok: true,
			value: {
				listing,
				receipt,
				ownerAddress: {
					id: ownerAddress.id,
					localPart: ownerAddress.localPart,
					givenTo: ownerAddress.givenTo,
					label: ownerAddress.label,
					policy: ownerAddress.policy,
					until: ownerAddress.until,
					issuedAt: bornAt,
					revokedAt: null
				}
			}
		};
	} catch (error) {
		// The home may have committed and then thrown (or the answer was lost): ask it first.
		const born = await deps.homes.birthOf(agentId).catch(() => null);
		if (born) {
			return {
				ok: true,
				value: { listing, receipt: born.receipt, ownerAddress: born.ownerAddress }
			};
		}
		await deps.directory.release(agentId);
		return {
			ok: false,
			error: new HomeUnavailableError(error instanceof Error ? error.message : String(error))
		};
	}
}

/**
 * A birth whose key is already listed: the same agent when the name and purpose match what the home
 * recorded, else a conflict. A listing whose home never opened is finished, not made again.
 */
async function retried(
	deps: AgentsDependencies,
	input: BirthAgentInput,
	request: Pick<BirthRequest, 'name' | 'purpose' | 'clientId'>,
	earlier: AgentListing
): Promise<BirthAgentResult> {
	if (earlier.organizationId !== input.organizationId) {
		return { ok: false, error: new BirthConflictError() };
	}
	const born = await deps.homes.birthOf(earlier.agentId);
	if (!born) {
		if (earlier.name !== request.name || earlier.purpose !== request.purpose) {
			return { ok: false, error: new BirthConflictError() };
		}
		return open(deps, input, earlier, request.clientId, true);
	}
	const asked = await contentHashOf(constitutionOf(request));
	if (born.receipt.contentHash !== asked) return { ok: false, error: new BirthConflictError() };
	const value: Born = { listing: earlier, receipt: born.receipt, ownerAddress: born.ownerAddress };
	return { ok: true, value };
}
