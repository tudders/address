import type { ActionReason } from '../domain/action';
import type { Memberships } from '../ports/memberships';
import type { ActionContext } from '../ports/turn-homes';

export interface AuthorityDependencies {
	readonly memberships: Memberships;
	/** Whether a role may approve an action: an admin, `agent: manage` (plan decision 2). */
	readonly mayApprove: (role: string) => boolean;
}

/** `user:<id>` → `<id>`; null for anything that is not a person. */
function userIdOf(key: string | null): string | null {
	return key?.startsWith('user:') ? key.slice('user:'.length) : null;
}

/**
 * Authority at execution (agents stage 6). Run by the turns consumer just before it dispatches a
 * `ready` action: the member who asked must still be a member, and, for an approved action, the
 * admin who granted it must still be able to. One membership read each, from the primary. Null
 * when the action may run; otherwise the reason to complete it `refused` with.
 */
export async function checkAuthority(
	deps: AuthorityDependencies,
	context: Pick<ActionContext, 'action' | 'approval' | 'agent'>
): Promise<Extract<ActionReason, 'initiator_left' | 'approver_lost'> | null> {
	const organizationId = context.agent.organizationId;
	const initiator = userIdOf(context.action.initiator);
	if (!initiator || (await deps.memberships.roleOf(organizationId, initiator)) === null) {
		return 'initiator_left';
	}
	if (context.approval?.status === 'granted') {
		const approver = userIdOf(context.approval.resolvedBy);
		const role = approver ? await deps.memberships.roleOf(organizationId, approver) : null;
		if (role === null || !deps.mayApprove(role)) return 'approver_lost';
	}
	return null;
}
