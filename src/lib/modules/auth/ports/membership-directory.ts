// What the admin tab needs in order to manage an organisation's people, in the product's own terms.
// No vendor type crosses this boundary, so the route and the UI never learn that Better Auth exists.

import type { OrganisationRole } from '../domain/role';

export interface OrganisationMember {
	readonly id: string;
	readonly userId: string;
	readonly name: string;
	readonly email: string;
	readonly role: OrganisationRole;
	readonly joinedAt: string;
}

export interface OrganisationInvitation {
	readonly id: string;
	readonly email: string;
	readonly role: OrganisationRole;
	readonly status: string;
	readonly expiresAt: string | null;
}

/**
 * Reading an organisation's people. Split from the writes below because the two have different
 * natures: a read is a row this repository owns and can fetch on one index, while a write has to go
 * through Better Auth or it loses the permission check and the hooks.
 *
 * Every method takes the organisation explicitly instead of inferring it from a session. That is
 * what lets a section ask its own question without re-establishing who is asking — the id is
 * resolved once per request and passed down (ADR 0003).
 *
 * Deliberately no `countMembers`. Counting is billed on rows scanned; the pages that show a count
 * are already rendering the list it counts, so it is `members.length` and costs nothing.
 */
export interface MembershipReader {
	listMembers(organisationId: string): Promise<readonly OrganisationMember[]>;
	listPendingInvitations(organisationId: string): Promise<readonly OrganisationInvitation[]>;
	/** The role a user holds in an organisation, or null when they are not a member of it. */
	roleOf(organisationId: string, userId: string): Promise<OrganisationRole | null>;
	/**
	 * Whether `email` (lower-cased) is the verified address of a member of the organisation. One
	 * user row by its unique email, one member row by user. For agent mail (agents stage 5).
	 */
	isVerifiedMember(organisationId: string, email: string): Promise<boolean>;
}

/**
 * Changing an organisation's people. Writes only — the reads live on `MembershipReader`.
 *
 * Every call carries the caller's headers, so the plugin resolves the active organisation from the
 * session rather than from anything a request body could claim, and applies its own permission
 * check on top of ours.
 */
export interface MembershipDirectory {
	invite(email: string, role: OrganisationRole): Promise<void>;
	cancelInvitation(invitationId: string): Promise<void>;
	changeRole(memberId: string, role: OrganisationRole): Promise<void>;
	removeMember(memberId: string): Promise<void>;
}
