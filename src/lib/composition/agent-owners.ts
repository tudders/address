// Who may instruct an agent by email: the one seam where `agents` (which agent, which organisation)
// meets `auth` (who belongs to it, at which address), so it lives in composition, the only layer
// allowed to assemble two modules.

import { createMembershipReader } from '$lib/modules/auth/server';
import type { OwnerContacts } from '$lib/modules/agents/server';

/**
 * The owners' verified addresses are the email addresses of the members of the agent's
 * organisation — the same people who can chat with it. Every sign-in here proves the address (an
 * emailed one-time code, or Google's verified email), so a member's address is a verified one. One
 * indexed read per email.
 */
export function organisationOwners(db: D1Database | D1DatabaseSession): OwnerContacts {
	const members = createMembershipReader(db);
	return {
		async verifiedEmails(listing) {
			const people = await members.listMembers(listing.organizationId);
			return people.map((member) => member.email).filter(Boolean);
		}
	};
}
