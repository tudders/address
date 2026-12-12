import { describe, expect, it } from 'vitest';

import type { Action } from '../domain/action';
import type { Approval } from '../domain/approval';
import { checkAuthority } from './check-authority';

// The authority re-check before an action runs: the initiator must still be a member, and the admin
// who granted it must still be able to (behavioural: "Authority at execution").

const agent = {
	id: 'agent-1',
	name: 'Scout',
	purpose: 'Find forums',
	organizationId: 'org-a',
	jurisdiction: null
};
const action = { initiator: 'user:ana', status: 'ready' } as unknown as Action;
const granted = { status: 'granted', resolvedBy: 'user:sam' } as unknown as Approval;

function world(roles: Record<string, string>) {
	const reads: string[] = [];
	return {
		reads,
		deps: {
			memberships: {
				roleOf: async (organizationId: string, userId: string) => {
					reads.push(`${organizationId}/${userId}`);
					return roles[userId] ?? null;
				}
			},
			mayApprove: (role: string) => role === 'owner' || role === 'admin'
		}
	};
}

describe('authority at execution', () => {
	it('lets an action run while its initiator is a member, with one read', async () => {
		const { deps, reads } = world({ ana: 'user' });
		expect(await checkAuthority(deps, { action, approval: null, agent })).toBeNull();
		expect(reads).toEqual(['org-a/ana']);
	});

	it('refuses an action whose initiator has left the organisation', async () => {
		const { deps } = world({ sam: 'admin' });
		expect(await checkAuthority(deps, { action, approval: granted, agent })).toBe('initiator_left');
	});

	it('runs an approved action while the approver can still approve', async () => {
		const { deps, reads } = world({ ana: 'user', sam: 'admin' });
		expect(await checkAuthority(deps, { action, approval: granted, agent })).toBeNull();
		expect(reads).toEqual(['org-a/ana', 'org-a/sam']);
	});

	it('refuses an approved action whose approver was demoted or removed', async () => {
		expect(
			await checkAuthority(world({ ana: 'user', sam: 'user' }).deps, {
				action,
				approval: granted,
				agent
			})
		).toBe('approver_lost');
		expect(
			await checkAuthority(world({ ana: 'user' }).deps, { action, approval: granted, agent })
		).toBe('approver_lost');
	});

	it('never takes something that is not a person as the initiator', async () => {
		const { deps } = world({ ana: 'user' });
		expect(
			await checkAuthority(deps, {
				action: { ...action, initiator: 'agent:x' as never },
				approval: null,
				agent
			})
		).toBe('initiator_left');
	});
});
