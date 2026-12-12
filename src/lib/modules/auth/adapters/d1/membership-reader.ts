// Reads an organisation's people directly rather than asking Better Auth.
//
// Same split as `organisation-profile`: the reads this repository owns are indexed row lookups, the
// writes go through the plugin so they keep its permission checks, uniqueness checks, and hooks.
//
// Why the reads moved. `auth.api.listMembers` and `auth.api.listInvitations` each run `orgMiddleware`
// + `orgSessionMiddleware` first, which re-establish session -> member -> user before the endpoint's
// own query. Two endpoints therefore proved identity twice, and `listMembers` added a
// `count(*) from base_auth_member` to fill in a `total` this app never renders — nine spans to answer
// three questions (docs/diag/people fetch 1.png).
//
// Each method here is one query on an existing index, so a section can ask for exactly what it
// renders and nothing else:
//
//   listMembers            -> base_auth_member_organizationId_idx, joined to the user by primary key
//   listPendingInvitations -> base_auth_invitation_organizationId_idx
//   roleOf                 -> base_auth_member_userId_idx, one row
//
// No aggregate anywhere. `count(*)` is billed on rows scanned, so counting members costs the whole
// table where reading them costs the rows rendered; where a count is wanted it is `members.length`
// on a list already fetched.
//
// Safe to read directly because nothing in the answer is session-shaped: the organisation id comes
// from the caller's own session and the caller has already been authorised.

import { getDb } from '$lib/platform/database/client';
import { and, asc, eq, gt } from 'drizzle-orm';
import { isOrganisationRole, type OrganisationRole } from '../../domain/role';
import type {
	MembershipReader,
	OrganisationInvitation,
	OrganisationMember
} from '../../ports/membership-directory';
import {
	base_auth_invitation,
	base_auth_member,
	base_auth_user
} from '../better-auth/schema.generated';

// A role that is not one of ours means the row predates the current vocabulary or was written by a
// path we do not control. Presenting it as `user` is the safe reading: it never grants anything.
function toRole(value: unknown): OrganisationRole {
	return isOrganisationRole(value) ? value : 'user';
}

function toIsoString(value: Date | null): string {
	return value instanceof Date ? value.toISOString() : new Date(0).toISOString();
}

export function createMembershipReader(d1: D1Database | D1DatabaseSession): MembershipReader {
	const db = getDb(d1, { base_auth_member, base_auth_invitation, base_auth_user });

	return {
		async listMembers(organisationId: string): Promise<readonly OrganisationMember[]> {
			const rows = await db
				.select({
					id: base_auth_member.id,
					userId: base_auth_member.userId,
					role: base_auth_member.role,
					joinedAt: base_auth_member.createdAt,
					name: base_auth_user.name,
					email: base_auth_user.email
				})
				.from(base_auth_member)
				.innerJoin(base_auth_user, eq(base_auth_user.id, base_auth_member.userId))
				.where(eq(base_auth_member.organizationId, organisationId))
				.orderBy(asc(base_auth_member.createdAt));

			return rows.map((row) => ({
				id: row.id,
				userId: row.userId,
				name: row.name || row.email || 'Unknown',
				email: row.email ?? '',
				role: toRole(row.role),
				joinedAt: toIsoString(row.joinedAt)
			}));
		},

		async listPendingInvitations(
			organisationId: string
		): Promise<readonly OrganisationInvitation[]> {
			// Pending and unexpired is decided in SQL rather than in a filter afterwards: an expired
			// invitation is not something the admin can act on, and fetching it only to drop it is rows
			// scanned for nothing.
			const rows = await db
				.select({
					id: base_auth_invitation.id,
					email: base_auth_invitation.email,
					role: base_auth_invitation.role,
					status: base_auth_invitation.status,
					expiresAt: base_auth_invitation.expiresAt
				})
				.from(base_auth_invitation)
				.where(
					and(
						eq(base_auth_invitation.organizationId, organisationId),
						eq(base_auth_invitation.status, 'pending'),
						gt(base_auth_invitation.expiresAt, new Date())
					)
				)
				.orderBy(asc(base_auth_invitation.createdAt));

			return rows.map((row) => ({
				id: row.id,
				email: row.email,
				role: toRole(row.role),
				status: row.status,
				expiresAt: row.expiresAt instanceof Date ? row.expiresAt.toISOString() : null
			}));
		},

		async isVerifiedMember(organisationId: string, email: string): Promise<boolean> {
			const rows = await db
				.select({ id: base_auth_member.id })
				.from(base_auth_user)
				.innerJoin(base_auth_member, eq(base_auth_member.userId, base_auth_user.id))
				.where(
					and(
						eq(base_auth_user.email, email.trim().toLowerCase()),
						eq(base_auth_user.emailVerified, true),
						eq(base_auth_member.organizationId, organisationId)
					)
				)
				.limit(1);
			return rows.length > 0;
		},

		async roleOf(organisationId: string, userId: string): Promise<OrganisationRole | null> {
			const rows = await db
				.select({ role: base_auth_member.role })
				.from(base_auth_member)
				.where(
					and(
						eq(base_auth_member.userId, userId),
						eq(base_auth_member.organizationId, organisationId)
					)
				)
				.limit(1);

			return rows[0] ? toRole(rows[0].role) : null;
		}
	};
}
