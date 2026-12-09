import { parseAmendment, type AgentProfile } from '../domain/agent';
import {
	AgentNotFoundError,
	AgentsError,
	HomeUnavailableError,
	InvalidAmendmentError
} from '../domain/errors';
import type { Receipt } from '../domain/receipt';
import type { AgentsDependencies } from './dependencies';

export interface AmendAgentInput {
	readonly organizationId: string;
	readonly userId: string;
	readonly agentId: string;
	readonly name?: string;
	readonly purpose?: string;
	readonly discoverable?: boolean;
}

export type AmendAgentResult =
	| { ok: true; value: { profile: AgentProfile; receipt: Receipt } }
	| { ok: false; error: AgentsError };

/**
 * Changes an agent's constitution. The home is the source of truth and is written first, and the
 * home's outbox carries the change to the directory, so this use case touches one store and cannot
 * leave the two half-updated.
 */
export async function amendAgent(
	deps: AgentsDependencies,
	input: AmendAgentInput
): Promise<AmendAgentResult> {
	let amendment;
	try {
		amendment = parseAmendment(input);
	} catch (error) {
		if (error instanceof InvalidAmendmentError) return { ok: false, error };
		throw error;
	}

	const listing = await deps.directory.findInOrganisation(input.organizationId, input.agentId);
	if (!listing) return { ok: false, error: new AgentNotFoundError() };

	try {
		const value = await deps.homes.amend(listing.agentId, {
			amendment,
			actor: `user:${input.userId}`,
			at: deps.now()
		});
		return { ok: true, value };
	} catch (error) {
		if (error instanceof AgentsError) return { ok: false, error };
		return {
			ok: false,
			error: new HomeUnavailableError(error instanceof Error ? error.message : String(error))
		};
	}
}
