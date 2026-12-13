import { afterEach, describe, expect, it, vi } from 'vitest';

import type { MemberAddresses } from '../../ports/member-addresses';
import type { MembershipEvents } from '../../ports/membership-events';
import { activeOrganisations, membershipHooks, type SessionStore } from './create-auth';

// What follows a membership change (agents stages 5 and 8): the organisation plugin's hooks, as
// `createAuth` gives them to Better Auth. The plugin calls `afterRemoveMember` once the member row
// is deleted, with the member, their user, and the organisation.

function world(memberRemoved: MembershipEvents['memberRemoved'] = async () => {}) {
	const forgotten: string[] = [];
	const told: string[] = [];
	const addresses: MemberAddresses = {
		isMember: async () => false,
		changed: async (organisationId, email) => void forgotten.push(`${organisationId}/${email}`),
		forget: async (organisationId) => void forgotten.push(organisationId)
	};
	const events: MembershipEvents = {
		memberRemoved: async (organisationId, userId) => {
			told.push(`${organisationId}/${userId}`);
			await memberRemoved(organisationId, userId);
		}
	};
	return { hooks: membershipHooks(addresses, events), addresses, forgotten, told };
}

const removal = {
	member: { id: 'member-1', userId: 'ana', organizationId: 'org-a', role: 'user' },
	user: { id: 'ana', email: 'ana@example.com' },
	organization: { id: 'org-a' }
};

afterEach(() => vi.restoreAllMocks());

describe('membershipHooks', () => {
	it('tells of a removal once, with the organisation and the user', async () => {
		const { hooks, told, forgotten } = world();

		await hooks.afterRemoveMember(removal);

		expect(told).toEqual(['org-a/ana']);
		// Stage 5's record is still dropped: their mail no longer instructs the agents.
		expect(forgotten).toEqual(['org-a/ana@example.com']);
	});

	it('does not fail the removal when the listener fails', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const { hooks, told } = world(async () => {
			throw new Error('a home could not be reached');
		});

		await expect(hooks.afterRemoveMember(removal)).resolves.toBeUndefined();

		expect(told).toEqual(['org-a/ana']);
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('tells nobody when someone joins: only a removal closes sockets', async () => {
		const { hooks, told, forgotten } = world();

		await hooks.afterAddMember(removal);
		await hooks.afterAcceptInvitation(removal);

		expect(told).toEqual([]);
		expect(forgotten).toEqual(['org-a/ana@example.com', 'org-a/ana@example.com']);
	});

	it('works with nobody listening', async () => {
		const forgotten: string[] = [];
		const hooks = membershipHooks({
			isMember: async () => false,
			changed: async (organisationId, email) => void forgotten.push(`${organisationId}/${email}`),
			forget: async () => {}
		});

		await hooks.afterRemoveMember(removal);

		expect(forgotten).toEqual(['org-a/ana@example.com']);
	});
});

// A member an admin removed kept the organisation active on their sessions (Better Auth 1.6 clears
// it only for someone who removes themselves), so every call that trusts the session kept working.
describe("a removed member's sessions", () => {
	function store(sessions: { token: string; activeOrganizationId?: string | null }[]) {
		const cleared: string[] = [];
		const sessionStore: SessionStore = {
			listSessions: async () => sessions,
			updateSession: async (token, change) => {
				expect(change).toEqual({ activeOrganizationId: null });
				cleared.push(token);
			}
		};
		return { sessionStore, cleared };
	}

	it('lose the organisation they were removed from, and only those', async () => {
		const { sessionStore, cleared } = store([
			{ token: 'laptop', activeOrganizationId: 'org-a' },
			{ token: 'phone', activeOrganizationId: 'org-b' },
			{ token: 'tablet', activeOrganizationId: null },
			{ token: 'desktop', activeOrganizationId: 'org-a' }
		]);

		await activeOrganisations(async () => sessionStore).clear('org-a', 'ana');

		expect(cleared).toEqual(['laptop', 'desktop']);
	});

	it('are cleared by the removal hook, before anyone is told', async () => {
		const order: string[] = [];
		const hooks = membershipHooks(
			{ isMember: async () => false, changed: async () => {}, forget: async () => {} },
			{ memberRemoved: async () => void order.push('told') },
			{ clear: async (organisationId, userId) => void order.push(`${organisationId}/${userId}`) }
		);

		await hooks.afterRemoveMember(removal);

		expect(order).toEqual(['org-a/ana', 'told']);
	});

	it('that cannot be cleared fail nothing: the sockets still close', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const told: string[] = [];
		const hooks = membershipHooks(
			{ isMember: async () => false, changed: async () => {}, forget: async () => {} },
			{ memberRemoved: async (organisationId) => void told.push(organisationId) },
			{
				clear: async () => {
					throw new Error('the session store could not be reached');
				}
			}
		);

		await expect(hooks.afterRemoveMember(removal)).resolves.toBeUndefined();

		expect(told).toEqual(['org-a']);
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('are not cleared when someone joins', async () => {
		const cleared: string[] = [];
		const hooks = membershipHooks(
			{ isMember: async () => false, changed: async () => {}, forget: async () => {} },
			undefined,
			{ clear: async (organisationId) => void cleared.push(organisationId) }
		);

		await hooks.afterAddMember(removal);
		await hooks.afterAcceptInvitation(removal);

		expect(cleared).toEqual([]);
	});
});
