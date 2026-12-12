import type { ActionReason } from '../domain/action';
import type { Initiator } from '../domain/turn';
import type { Memberships } from '../ports/memberships';
import type { ActionContext } from '../ports/turn-homes';

export interface AuthorityDependencies {
	readonly memberships: Memberships;
	/** Whether a role may approve an action: an admin, `agent: manage` (plan decision 2). */
	readonly mayApprove: (role: string) => boolean;
}

export type AuthorityLost = Extract<
	ActionReason,
	'initiator_left' | 'approver_lost' | 'hook_revoked'
>;

/** `user:<id>` → `<id>`; null for anything that is not a person. */
function userIdOf(key: string | null): string | null {
	return key?.startsWith('user:') ? key.slice('user:'.length) : null;
}

/**
 * Whoever asked may still ask: one read each, never a cache (stage 7 plan, decision 5).
 *
 * - A member, by chat: still a member of the organisation, by user id (stage 6).
 * - A member's address, by mail: still a member's verified address, read from the D1 primary, so the
 *   up-to-60-second lag of the KV copy of member addresses never lets a removed member's mail act.
 * - A hook: not revoked, as the home read it with the action.
 *
 * The initiator must be the one the action recorded. A context that names anyone else is refused,
 * never trusted: who asked is the root's author, fixed when the action was proposed.
 */
async function initiatorStays(
	deps: AuthorityDependencies,
	organizationId: string,
	recorded: string,
	initiator: Initiator
): Promise<AuthorityLost | null> {
	if (initiator.key !== recorded) return 'initiator_left';
	switch (initiator.kind) {
		case 'member': {
			const userId = userIdOf(initiator.key);
			return userId && (await deps.memberships.roleOf(organizationId, userId)) !== null
				? null
				: 'initiator_left';
		}
		case 'address': {
			// The address the action recorded, not a copy of it: one string decides who is asked about.
			const email = initiator.key.slice('person:'.length);
			return email && (await deps.memberships.isMemberAddress(organizationId, email))
				? null
				: 'initiator_left';
		}
		case 'hook':
			return initiator.revoked ? 'hook_revoked' : null;
		default:
			return 'initiator_left';
	}
}

/**
 * Authority at execution (agents stages 6 and 7). Run by the turns consumer just before it
 * dispatches a `ready` action: whoever asked must still be able to (above), and, for an approved
 * action, the admin who granted it must still be able to. Null when the action may run; otherwise
 * the reason to complete it `refused` with.
 */
export async function checkAuthority(
	deps: AuthorityDependencies,
	context: Pick<ActionContext, 'action' | 'approval' | 'agent' | 'initiator'>
): Promise<AuthorityLost | null> {
	const organizationId = context.agent.organizationId;
	const lost = await initiatorStays(
		deps,
		organizationId,
		context.action.initiator,
		context.initiator
	);
	if (lost) return lost;
	if (context.approval?.status === 'granted') {
		const approver = userIdOf(context.approval.resolvedBy);
		const role = approver ? await deps.memberships.roleOf(organizationId, approver) : null;
		if (role === null || !deps.mayApprove(role)) return 'approver_lost';
	}
	return null;
}
