// Who may instruct an agent by email: the one seam where `agents` (which organisation owns the agent)
// meets `auth` (who belongs to it, at which address), so it lives in composition, the only layer
// allowed to assemble two modules.

import { createMemberAddresses, createMembershipReader } from '$lib/modules/auth/server';
import type { OwnerContacts } from '$lib/modules/agents/server';

/**
 * The owners' verified addresses are the email addresses of the members of the agent's
 * organisation — the same people who can chat with it. Every sign-in here proves the address (an
 * emailed one-time code, or Google's verified email), so a member's address is a verified one.
 * Read from `auth`'s KV record, rewritten on every membership change, so inbound mail reads no
 * database (agents stage 4). Asked only for mail that already passed DMARC.
 */
export function organisationOwners(env: Pick<Env, 'AUTH_KV' | 'DB'>): OwnerContacts {
	const addresses = createMemberAddresses(env.AUTH_KV, createMembershipReader(env.DB));
	return { verifiedEmails: (organizationId) => addresses.addressesOf(organizationId) };
}
