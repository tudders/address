import { ApiRefusal, envOf, readBody, respondWith } from '$lib/composition/json-api';
import { createPendingInvitationLookup, ensureActiveOrganisation } from '$lib/modules/auth/server';
import { createValidator } from '$lib/shared/validation';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// The app layout's organisation bootstrap, for a client that never loads `/app` (Q6): the Expo app
// calls it after signing in, and whenever its session has no active organisation. The same
// `ensureActiveOrganisation`, so the same policy (docs/architecture/database.md rule 20): already
// active → a membership made active → a pending invitation (never a new organisation) → only then an
// organisation of their own. Where the web sends an invited person to `/invitations/<id>`, this
// answers `invited` and the app shows the invitation.
//
// Making an organisation active sets the session's cookies on this response (Better Auth's
// SvelteKit cookie plugin), so a native client must store them as it stores a sign-in's.

const emptyBody = createValidator<Record<string, never>>({
	type: 'object',
	properties: {},
	additionalProperties: false,
	errorMessage: 'Send an empty JSON object: {}. The organisation comes from your session.'
});

export const POST: RequestHandler = ({ request, locals, platform }) =>
	respondWith(
		'session bootstrap',
		() => null,
		async () => {
			const env = envOf(platform);
			const user = locals.user;
			if (!user) throw new ApiRefusal(401, 'unauthenticated', 'Sign in first.');
			await readBody(request, emptyBody);

			const bootstrap = await ensureActiveOrganisation(
				locals.auth,
				request.headers,
				user,
				locals.session?.activeOrganizationId,
				createPendingInvitationLookup(env.DB)
			);
			return json(bootstrap);
		}
	);
