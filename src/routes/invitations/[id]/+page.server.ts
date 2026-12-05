// Accepting an invitation. This is the path rule 20 depends on: a user who arrives this way joins an
// existing organisation and must never be given a personal one.
//
// The invitation id is the capability. It is not a tenancy claim -- the plugin resolves the
// organisation from the stored invitation, so nothing here trusts a request body.

import { redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params, request, url }) => {
	// Signing in has to come first, and has to come back here afterwards, or the accept would be
	// attributed to nobody.
	if (!locals.user) redirect(303, `/login?redirect=${encodeURIComponent(url.pathname)}`);

	// The plugin refuses an invitation whose recipient is not the signed-in user, which is the
	// behaviour we want -- but "wrong account" and "expired" need different answers from the person
	// reading the page, so they are not collapsed into one message.
	const invitation = await locals.auth.api
		.getInvitation({ headers: request.headers, query: { id: params.id } })
		.catch((cause: unknown) => (cause instanceof Error ? cause : new Error('unknown')));

	if (invitation instanceof Error) {
		const wrongRecipient = /recipient/i.test(invitation.message);
		return {
			invitation: null,
			problem: wrongRecipient
				? `This invitation was sent to a different email address. Sign in as that person to accept it — you are currently signed in as ${locals.user.email}.`
				: 'This invitation has expired or has already been used.'
		};
	}

	return {
		invitation: {
			id: params.id,
			email: invitation.email,
			role: invitation.role,
			organisationName: invitation.organizationName ?? 'the organisation'
		},
		problem: null
	};
};

export const actions: Actions = {
	accept: async ({ locals, params, request }) => {
		if (!locals.user) redirect(303, '/login');

		const accepted = await locals.auth.api.acceptInvitation({
			headers: request.headers,
			body: { invitationId: params.id }
		});

		// The organisation comes from the acceptance itself. Taking `listOrganizations()[0]` instead
		// was ordering-dependent: a user who already belonged somewhere could accept an invitation and
		// be dropped straight back into their previous organisation, which looked exactly like the
		// invitation having failed.
		const organizationId = accepted?.member?.organizationId ?? accepted?.invitation?.organizationId;
		if (organizationId) {
			await locals.auth.api.setActiveOrganization({
				headers: request.headers,
				body: { organizationId }
			});
		}

		redirect(303, '/app');
	},

	// Without a way out, the bootstrap would loop: a user with a pending invitation is sent here
	// every time they open the app, and declining is the only other answer to "join, or have your
	// own?". Rejecting clears the invitation, so the next visit creates their organisation normally.
	decline: async ({ locals, params, request }) => {
		if (!locals.user) redirect(303, '/login');

		await locals.auth.api.rejectInvitation({
			headers: request.headers,
			body: { invitationId: params.id }
		});

		redirect(303, '/app');
	}
};
