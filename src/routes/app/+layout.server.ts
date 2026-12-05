import { createPendingInvitationLookup, ensureActiveOrganisation } from '$lib/modules/auth/server';
import { error, redirect } from '@sveltejs/kit';
import type { LayoutServerLoad } from './$types';

// Holds rule 20 from docs/architecture/database.md: no session reaches the app without an active
// organisation. Every load and action below this layout can therefore take `organizationId` from the
// session and never from the request.
export const load: LayoutServerLoad = async ({ locals, platform, request }) => {
	const user = locals.user;
	if (!user) redirect(303, '/login');
	if (!platform) error(503, 'Platform bindings are unavailable.');

	const bootstrap = await ensureActiveOrganisation(
		locals.auth,
		request.headers,
		user,
		locals.session?.activeOrganizationId,
		createPendingInvitationLookup(platform.env.DB)
	);

	// Invited but not yet accepted. Sending them to the invitation is the whole point: the
	// alternative — the behaviour this replaced — was to hand them an organisation of their own and
	// leave the one they were invited to unclaimed.
	if (bootstrap.status === 'invited') redirect(303, `/invitations/${bootstrap.invitationId}`);

	return {
		user,
		organizationId: bootstrap.status === 'active' ? bootstrap.organizationId : null
	};
};
