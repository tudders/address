import { addressOf, parseBirthRequest, type AgentListing } from '../domain/agent';
import {
	AgentsError,
	HandleTakenError,
	HomeUnavailableError,
	InvalidBirthError
} from '../domain/errors';
import type { Receipt } from '../domain/receipt';
import type { AgentsDependencies } from './dependencies';

export interface BirthAgentInput {
	readonly organizationId: string;
	readonly userId: string;
	readonly handle: string;
	readonly name: string;
	readonly purpose: string;
}

export type BirthAgentResult =
	| { ok: true; value: { listing: AgentListing; receipt: Receipt } }
	| { ok: false; error: AgentsError };

/**
 * Claims the handle in the directory, then opens the agent's home. Two stores and no transaction
 * between them, so the order is deliberate: the claim is cheap and is the uniqueness check, and a
 * home that fails to open has its claim released. The reverse order would leave homes nobody can
 * find.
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

	const listing: AgentListing = {
		agentId: deps.newId(),
		handle: request.handle,
		address: addressOf(request.handle),
		name: request.name,
		purpose: request.purpose,
		organizationId: input.organizationId,
		bornByUserId: input.userId,
		bornAt: deps.now()
	};

	if ((await deps.directory.claim(listing)) === 'taken') {
		return { ok: false, error: new HandleTakenError(request.handle) };
	}

	try {
		const receipt = await deps.homes.birth({
			agentId: listing.agentId,
			handle: listing.handle,
			name: listing.name,
			purpose: listing.purpose,
			actor: `user:${input.userId}`,
			bornAt: listing.bornAt
		});
		return { ok: true, value: { listing, receipt } };
	} catch (error) {
		await deps.directory.release(listing.agentId);
		return {
			ok: false,
			error: new HomeUnavailableError(error instanceof Error ? error.message : String(error))
		};
	}
}
