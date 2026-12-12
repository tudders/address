import { describe, expect, it } from 'vitest';

import type { Action } from '../domain/action';
import type { Approval } from '../domain/approval';
import type { Initiator } from '../domain/turn';
import { checkAuthority } from './check-authority';

// The authority re-check before an action runs: whoever asked must still be able to, and the admin
// who granted it must still be able to (behavioural: "Authority at execution", stages 6 and 7).

const agent = {
	id: 'agent-1',
	name: 'Scout',
	purpose: 'Find forums',
	organizationId: 'org-a',
	jurisdiction: null
};
const ana: Initiator = { kind: 'member', key: 'user:ana' };
const action = { initiator: 'user:ana', status: 'ready' } as unknown as Action;
const granted = { status: 'granted', resolvedBy: 'user:sam' } as unknown as Approval;

const mailed = { initiator: 'person:ana@example.com', status: 'ready' } as unknown as Action;
const anaByMail: Initiator = {
	kind: 'address',
	key: 'person:ana@example.com',
	email: 'ana@example.com'
};
const hooked = { initiator: 'hook:h1', status: 'ready' } as unknown as Action;
const hook = (revoked: boolean): Initiator => ({
	kind: 'hook',
	key: 'hook:h1',
	hookId: 'h1',
	revoked
});

function world(roles: Record<string, string>, addresses: readonly string[] = []) {
	const reads: string[] = [];
	return {
		reads,
		deps: {
			memberships: {
				roleOf: async (organizationId: string, userId: string) => {
					reads.push(`${organizationId}/${userId}`);
					return roles[userId] ?? null;
				},
				isMemberAddress: async (organizationId: string, email: string) => {
					reads.push(`${organizationId}/${email}`);
					return organizationId === 'org-a' && addresses.includes(email);
				}
			},
			mayApprove: (role: string) => role === 'owner' || role === 'admin'
		}
	};
}

describe('authority at execution', () => {
	it('lets an action run while its initiator is a member, with one read', async () => {
		const { deps, reads } = world({ ana: 'user' });
		expect(
			await checkAuthority(deps, { action, approval: null, agent, initiator: ana })
		).toBeNull();
		expect(reads).toEqual(['org-a/ana']);
	});

	it('refuses an action whose initiator has left the organisation', async () => {
		const { deps } = world({ sam: 'admin' });
		expect(await checkAuthority(deps, { action, approval: granted, agent, initiator: ana })).toBe(
			'initiator_left'
		);
	});

	it('runs an approved action while the approver can still approve', async () => {
		const { deps, reads } = world({ ana: 'user', sam: 'admin' });
		expect(
			await checkAuthority(deps, { action, approval: granted, agent, initiator: ana })
		).toBeNull();
		expect(reads).toEqual(['org-a/ana', 'org-a/sam']);
	});

	it('refuses an approved action whose approver was demoted or removed', async () => {
		expect(
			await checkAuthority(world({ ana: 'user', sam: 'user' }).deps, {
				action,
				approval: granted,
				agent,
				initiator: ana
			})
		).toBe('approver_lost');
		expect(
			await checkAuthority(world({ ana: 'user' }).deps, {
				action,
				approval: granted,
				agent,
				initiator: ana
			})
		).toBe('approver_lost');
	});

	it('never takes something that is not a person as a member', async () => {
		const { deps } = world({ ana: 'user' });
		expect(
			await checkAuthority(deps, {
				action: { ...action, initiator: 'agent:x' as never },
				approval: null,
				agent,
				initiator: { kind: 'member', key: 'agent:x' as never }
			})
		).toBe('initiator_left');
	});

	it('refuses a context whose initiator is not the one the action recorded', async () => {
		const { deps, reads } = world({ ana: 'user', bob: 'admin' });
		expect(
			await checkAuthority(deps, {
				action,
				approval: null,
				agent,
				initiator: { kind: 'member', key: 'user:bob' }
			})
		).toBe('initiator_left');
		expect(reads).toEqual([]);
	});
});

describe('authority for mail (stage 7)', () => {
	it("runs while the mail's address is still a member's verified address, read once", async () => {
		const { deps, reads } = world({}, ['ana@example.com']);
		expect(
			await checkAuthority(deps, { action: mailed, approval: null, agent, initiator: anaByMail })
		).toBeNull();
		expect(reads).toEqual(['org-a/ana@example.com']);
	});

	it('refuses when the sender was removed, or the address stopped being theirs', async () => {
		const { deps } = world({ ana: 'user' }, []);
		expect(
			await checkAuthority(deps, { action: mailed, approval: null, agent, initiator: anaByMail })
		).toBe('initiator_left');
	});

	it('asks about the address the action recorded, never a different one in the context', async () => {
		const { deps, reads } = world({}, ['sam@example.com']);
		expect(
			await checkAuthority(deps, {
				action: mailed,
				approval: null,
				agent,
				initiator: { ...anaByMail, email: 'sam@example.com' } as Initiator
			})
		).toBe('initiator_left');
		expect(reads).toEqual(['org-a/ana@example.com']);
	});

	it('asks for a member role by user id, never for a mailed action', async () => {
		const { deps, reads } = world({ ana: 'admin' }, ['ana@example.com']);
		await checkAuthority(deps, { action: mailed, approval: null, agent, initiator: anaByMail });
		expect(reads).not.toContain('org-a/ana');
	});

	it('still checks the approver of a mailed action', async () => {
		const { deps } = world({ sam: 'user' }, ['ana@example.com']);
		expect(
			await checkAuthority(deps, { action: mailed, approval: granted, agent, initiator: anaByMail })
		).toBe('approver_lost');
	});
});

describe('authority for a hook (stage 7)', () => {
	it('runs while the hook is not revoked, with no membership read', async () => {
		const { deps, reads } = world({});
		expect(
			await checkAuthority(deps, { action: hooked, approval: null, agent, initiator: hook(false) })
		).toBeNull();
		expect(reads).toEqual([]);
	});

	it('refuses hook_revoked once the hook was revoked', async () => {
		const { deps } = world({ sam: 'admin' });
		expect(
			await checkAuthority(deps, {
				action: hooked,
				approval: granted,
				agent,
				initiator: hook(true)
			})
		).toBe('hook_revoked');
	});

	it('still checks the approver of a hook-started action', async () => {
		const { deps } = world({});
		expect(
			await checkAuthority(deps, {
				action: hooked,
				approval: granted,
				agent,
				initiator: hook(false)
			})
		).toBe('approver_lost');
	});
});
