import { callbackUrl, createIntegrations } from '$lib/modules/integrations/server';
import { createValidator } from '$lib/shared/validation';
import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// Whatever a vendor puts on the callback is untrusted input like any other query payload. Neither
// value is interpreted here -- the state is looked up, the code is forwarded to the vendor's token
// endpoint -- but both must at least be present and be strings.
const callbackQuery = createValidator<{ code: string; state: string }>({
	type: 'object',
	required: ['code', 'state'],
	properties: {
		code: { type: 'string', minLength: 1 },
		state: { type: 'string', minLength: 1 }
	},
	errorMessage: 'That callback was missing its code or state.'
});

export const GET: RequestHandler = async ({ url, locals, platform }) => {
	// The callback lands in the tenant's browser, so an unauthenticated hit is a stale tab, not an
	// attack to explain. The state check below is what actually secures this endpoint.
	if (!locals.user) redirect(303, '/login');
	if (!platform) redirect(303, back('Platform bindings are unavailable.'));

	// The tenant pressed "cancel" at the vendor, or the vendor refused the request outright. This is
	// an ordinary outcome, not an error: say so and send them back.
	const denied = url.searchParams.get('error');
	if (denied) {
		const description = url.searchParams.get('error_description');
		redirect(
			303,
			back(
				denied === 'access_denied'
					? 'Authorization was cancelled, so nothing was connected.'
					: `The provider refused the authorization: ${description ?? denied}.`
			)
		);
	}

	const parsed = callbackQuery.parse({
		code: url.searchParams.get('code') ?? undefined,
		state: url.searchParams.get('state') ?? undefined
	});
	if (!parsed.ok) redirect(303, back(parsed.message));

	const result = await createIntegrations(platform.env).completeAuthorization({
		code: parsed.value.code,
		state: parsed.value.state,
		redirectUri: callbackUrl(url.origin)
	});

	if (!result.ok) redirect(303, back(result.error.message));

	redirect(
		303,
		withMessage(result.value.redirectPath, `Connected ${result.value.connection.displayName}.`)
	);
};

function back(message: string): string {
	return withMessage('/app/integrations', message, 'problem');
}

// The outcome travels as a query parameter because a redirect cannot carry an action result. The
// page renders it as text and nothing else, so a crafted link can put a sentence on the screen and
// no more. `problem` versus `notice` is what stops a failure from being styled as a success.
function withMessage(path: string, message: string, key: 'notice' | 'problem' = 'notice'): string {
	const separator = path.includes('?') ? '&' : '?';
	return `${path}${separator}${key}=${encodeURIComponent(message)}`;
}
