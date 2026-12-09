import { AgentNotFoundError, AgentsError, HomeUnavailableError } from '../domain/errors';
import type { Receipt } from '../domain/receipt';
import type { HookSecret } from '../ports/agent-homes';
import type { AgentsDependencies } from './dependencies';

export interface RotateHookInput {
	readonly organizationId: string;
	readonly userId: string;
	readonly handle: string;
}

export type RotateHookResult =
	{ ok: true; value: { hook: HookSecret; receipt: Receipt } } | { ok: false; error: AgentsError };

/**
 * The owner makes their agent a new webhook signing secret. The old one stops working at once, and
 * the rotation is an `update` receipt on `agent:<handle>/hook` by the owner.
 */
export async function rotateHook(
	deps: AgentsDependencies,
	input: RotateHookInput
): Promise<RotateHookResult> {
	const listing = await deps.directory.findInOrganisation(input.organizationId, input.handle);
	if (!listing) return { ok: false, error: new AgentNotFoundError() };
	try {
		const value = await deps.homes.rotateHookSecret(listing.agentId, {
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
