// Reads the invitation table directly rather than asking Better Auth.
//
// The plugin's `listUserInvitations` endpoint refuses with FORBIDDEN when the session's user is not
// yet marked as email-verified. OTP sign-in does set that flag — but the session this bootstrap runs
// against can still carry the pre-verification snapshot, and the endpoint then reports an error that
// is indistinguishable, to a caller, from "no invitations". Deciding "create them an organisation of
// their own" on the back of that is how an invited user ended up alone in a new organisation.
//
// One indexed read on a table this repository owns has no such ambiguity: either a pending
// invitation exists for the address or it does not.

import { getDb } from '$lib/platform/database/client';
import { and, eq, gt } from 'drizzle-orm';
import { base_auth_invitation } from '../better-auth/schema.generated';
import type { PendingInvitationLookup } from '../../ports/pending-invitation-lookup';

export function createPendingInvitationLookup(
	d1: D1Database | D1DatabaseSession
): PendingInvitationLookup {
	const db = getDb(d1, { base_auth_invitation });

	return {
		async firstFor(email: string): Promise<string | null> {
			// Expiry is checked here rather than left to the accept step: an expired invitation must not
			// hold someone out of the app, and `base_auth_invitation_email_idx` makes the lookup cheap.
			const rows = await db
				.select({ id: base_auth_invitation.id })
				.from(base_auth_invitation)
				.where(
					and(
						eq(base_auth_invitation.email, email),
						eq(base_auth_invitation.status, 'pending'),
						gt(base_auth_invitation.expiresAt, new Date())
					)
				)
				.limit(1);

			return rows[0]?.id ?? null;
		}
	};
}
