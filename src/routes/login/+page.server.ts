import { safeRedirect } from '$lib/shared/safe-redirect';
import { createValidator } from '$lib/shared/validation';
import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

// The query payload is validated at the boundary like any other inbound data. This bounds the shape
// and length; it does not decide whether the destination is safe to visit, which is a separate
// question answered by `safeRedirect`. A schema cannot tell an internal path from `//evil.example`.
//
// `additionalProperties` is left open deliberately: other parameters may ride along on a login URL
// and are none of this route's business.
const validateQuery = createValidator<{ redirect?: string }>({
	type: 'object',
	properties: { redirect: { type: 'string', maxLength: 512 } },
	errorMessage: 'Invalid sign-in destination.'
});

export const load: PageServerLoad = ({ locals, platform, url }) => {
	// Where the visitor was headed before they were asked to sign in. An invitation link is the case
	// that matters: without carrying this through, an invitee signs in, lands on /app, and is handed
	// an organisation of their own while the invitation goes unaccepted.
	const parsed = validateQuery.parse(Object.fromEntries(url.searchParams));
	const redirectTo = safeRedirect(parsed.ok ? parsed.value.redirect : null);

	if (locals.user) redirect(303, redirectTo);
	return { turnstileSiteKey: platform?.env.PUBLIC_TURNSTILE_SITE_KEY ?? '', redirectTo };
};
