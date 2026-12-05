// Holds the invariant from docs/architecture/database.md rule 20: no session reaches the app without
// an active organisation.
//
// Deliberately not "every user gets a personal organisation at signup". A user who arrives by
// accepting an invitation already has a membership, and creating a personal organisation for them
// too would strand them in an empty organisation on first login and leave a junk one behind forever.
//
// The order is: already active -> already a member -> invited but not yet accepted -> only then
// create. That third step is not decoration. Membership only exists *after* acceptance, so a user
// who reaches the app with an invitation still pending looks identical to a brand new signup — and
// was, until this check existed, given an organisation of their own while the invitation they came
// for went unclaimed.

import type { PendingInvitationLookup } from '../../ports/pending-invitation-lookup';
import type { Auth } from './create-auth';

/**
 * What the app should do with this session.
 *
 * A discriminated result rather than a nullable id, because "send them to the invitation they were
 * sent" is a genuinely different outcome from "they have an organisation" and silently collapsed
 * into the same `null` before.
 */
export type OrganisationBootstrap =
	| { readonly status: 'active'; readonly organizationId: string }
	| { readonly status: 'invited'; readonly invitationId: string }
	| { readonly status: 'unresolved' };

function personalOrganisationName(user: { name?: string | null; email: string }): string {
	const label = user.name?.trim() || user.email.split('@')[0];
	return `${label}'s organisation`;
}

// Slugs are unique across the deployment, so a name collision between two users must not fail the
// first login. The random suffix keeps it unique without making the slug meaningful.
function personalOrganisationSlug(user: { email: string }): string {
	const stem =
		user.email
			.split('@')[0]
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, '-')
			.replace(/^-|-$/g, '') || 'org';
	return `${stem}-${crypto.randomUUID().slice(0, 8)}`;
}

export async function ensureActiveOrganisation(
	auth: Auth,
	headers: Headers,
	user: { id: string; name?: string | null; email: string },
	activeOrganizationId: string | null | undefined,
	pendingInvitations: PendingInvitationLookup
): Promise<OrganisationBootstrap> {
	if (activeOrganizationId) return { status: 'active', organizationId: activeOrganizationId };

	const existing = await auth.api.listOrganizations({ headers });
	const first = existing?.[0];

	if (first) {
		await auth.api.setActiveOrganization({ headers, body: { organizationId: first.id } });
		return { status: 'active', organizationId: first.id };
	}

	// No membership yet — but an unaccepted invitation means they were never meant to have one of
	// their own.
	//
	// Deliberately not wrapped in a catch. An earlier version swallowed the failure and carried on to
	// create an organisation, which turned "the lookup did not answer" into the single most
	// destructive interpretation available: a user invited to a team, alone in a new organisation,
	// with the invitation stranded behind them. Creating is irreversible and joining is not, so an
	// error here must stop the request, not fall through to it.
	const invitationId = await pendingInvitations.firstFor(user.email);
	if (invitationId) return { status: 'invited', invitationId };

	const created = await auth.api.createOrganization({
		headers,
		body: {
			name: personalOrganisationName(user),
			slug: personalOrganisationSlug(user),
			userId: user.id
		}
	});

	if (!created) return { status: 'unresolved' };

	await auth.api.setActiveOrganization({ headers, body: { organizationId: created.id } });
	return { status: 'active', organizationId: created.id };
}
