// Who may instruct an agent by email: the one seam where `agents` (which organisation owns the agent)
// meets `auth` (who belongs to it, at which address), so it lives in composition, the only layer
// allowed to assemble two modules.

import { createMemberAddresses, createMembershipReader } from '$lib/modules/auth/server';
import type { OwnerContacts } from '$lib/modules/agents/server';

/**
 * The owners' verified addresses are the verified email addresses of the members of the agent's
 * organisation — the same people who can chat with it. Asked one address at a time, from `auth`'s
 * KV key for that address, so inbound mail reads no database once an address has been asked about
 * (agents stage 5). Asked only for mail the receiving server vouched for.
 */
export function organisationOwners(env: Pick<Env, 'AUTH_KV' | 'DB'>): OwnerContacts {
	const addresses = createMemberAddresses(env.AUTH_KV, createMembershipReader(env.DB));
	return {
		isOwnerAddress: (organizationId, email) => addresses.isMember(organizationId, email)
	};
}
