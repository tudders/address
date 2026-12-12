import { addressOf, agentRules, parseBirthRequest, type AgentListing } from '../domain/agent';
import {
	AgentLimitError,
	AgentsError,
	HomeUnavailableError,
	InvalidBirthError
} from '../domain/errors';
import { ownerAddressRequest, type IssuedAddress } from '../domain/mail-address';
import type { Receipt } from '../domain/receipt';
import type { AgentsDependencies } from './dependencies';

export interface BirthAgentInput {
	readonly organizationId: string;
	readonly userId: string;
	readonly name: string;
	readonly purpose: string;
}

export type BirthAgentResult =
	| {
			ok: true;
			value: { listing: AgentListing; receipt: Receipt; ownerAddress: IssuedAddress };
	  }
	| { ok: false; error: AgentsError };

/**
 * Makes an agent: an id no one has to check (ADR 0007), a listing in the directory, and a home that
 * records its birth and the one mail address it starts with, the one its owner keeps as a contact.
 *
 * Three stores and no transaction between them, so the order is deliberate. The mail route is
 * written first: a route to a home that never opened leads nowhere, because the home decides what it
 * accepts. The listing comes next and is released if the home fails to open, so no agent is listed
 * without a home.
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

	// The cap reads at most `perOrganisation` ids from one index range; no count. Two births racing
	// past it can make a sixth agent. That is accepted while the cap is a soft product rule.
	const existing = await deps.directory.firstInOrganisation(
		input.organizationId,
		agentRules.perOrganisation
	);
	if (existing.length >= agentRules.perOrganisation) {
		return { ok: false, error: new AgentLimitError(agentRules.perOrganisation) };
	}

	const agentId = deps.newAgentId();
	// No jurisdiction can be chosen yet; this is where the choice will be made and recorded.
	const jurisdiction = null;
	const bornAt = deps.now();
	const listing: AgentListing = {
		agentId,
		address: addressOf(agentId),
		name: request.name,
		purpose: request.purpose,
		organizationId: input.organizationId,
		bornByUserId: input.userId,
		jurisdiction,
		bornAt
	};
	const ownerAddress = {
		...ownerAddressRequest(input.userId),
		id: deps.newId(),
		localPart: deps.newLocalPart(request.name),
		actor: `user:${input.userId}`,
		at: bornAt
	};

	await deps.routes.put(ownerAddress.localPart, {
		agentId,
		addressId: ownerAddress.id,
		jurisdiction
	});
	await deps.directory.register(listing);

	try {
		const receipt = await deps.homes.birth({
			agentId,
			owner: { organizationId: input.organizationId, bornBy: `user:${input.userId}`, jurisdiction },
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
		await deps.directory.release(agentId);
		return {
			ok: false,
			error: new HomeUnavailableError(error instanceof Error ? error.message : String(error))
		};
	}
}
