import type { Resolved, ApprovalDecision } from '../domain/approval';
import { AgentsError, HomeUnavailableError } from '../domain/errors';
import type { AgentsDependencies } from './dependencies';
import { keyOf } from './open-home';

export interface DecideApprovalInput {
	readonly organizationId: string;
	/** The admin deciding. Whether they may is the caller's check (`agent: manage`). */
	readonly userId: string;
	readonly agentId: string;
	readonly approvalId: string;
	readonly decision: ApprovalDecision;
}

export type DecideApprovalResult =
	{ ok: true; value: Resolved } | { ok: false; error: AgentsError };

/**
 * An admin grants or revokes an action that waits (agents stage 6). The home writes the `grant` or
 * `revoke` receipt and, for a grant, queues the action; nothing here calls a model. The same decision
 * twice answers with the first; the other decision is a conflict.
 */
export async function decideApproval(
	deps: AgentsDependencies,
	input: DecideApprovalInput
): Promise<DecideApprovalResult> {
	try {
		const value = await deps.homes.resolveApproval(keyOf(input), input.approvalId, {
			decision: input.decision,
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
