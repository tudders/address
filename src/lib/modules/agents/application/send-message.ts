import { trustOf } from '../domain/item';
import { parseMessageDraft } from '../domain/message';
import {
	AgentNotFoundError,
	AgentsError,
	HomeUnavailableError,
	InvalidMessageError
} from '../domain/errors';
import type { Posted } from '../ports/agent-homes';
import type { AgentsDependencies } from './dependencies';

export interface SendMessageInput {
	readonly organizationId: string;
	readonly userId: string;
	readonly agentId: string;
	readonly body: string;
	readonly clientId: string;
}

export type SendMessageResult = { ok: true; value: Posted } | { ok: false; error: AgentsError };

/**
 * The owner says something to their agent. The home stores it once, with its receipt, and hands it
 * on to be answered; this returns as soon as it is stored. Delivery never waits for thinking.
 */
export async function sendMessage(
	deps: AgentsDependencies,
	input: SendMessageInput
): Promise<SendMessageResult> {
	let draft;
	try {
		draft = parseMessageDraft(input);
	} catch (error) {
		if (error instanceof InvalidMessageError) return { ok: false, error };
		throw error;
	}

	const listing = await deps.directory.findInOrganisation(input.organizationId, input.agentId);
	if (!listing) return { ok: false, error: new AgentNotFoundError() };

	try {
		const value = await deps.homes.post(listing.agentId, {
			draft,
			author: `user:${input.userId}`,
			// Only a signed-in member of the owning organisation reaches this point.
			trust: trustOf({ kind: 'owner-session' }),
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
