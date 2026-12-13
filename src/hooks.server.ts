import { building } from '$app/environment';
import { membershipEventsFor } from '$lib/composition/live';
import {
	createAuth,
	createCallerRoleResolver,
	createMembershipReader
} from '$lib/modules/auth/server';
import {
	D1_BOOKMARK_COOKIE,
	appendBookmarkCookie,
	openDatabaseSession,
	rawDatabase,
	withDatabaseSession
} from '$lib/platform/database/session';
import type { Handle } from '@sveltejs/kit';

/**
 * Machine ingress: inbound mail (handed over by `worker.js`) and agents' signed webhooks. Neither
 * carries a browser session, so neither should pay to look for one: no Better Auth session read and
 * no bookmark cookie on the way out (agents stage 5).
 */
const isMachineIngress = (pathname: string) => pathname.startsWith('/hooks/');

export const handle: Handle = async ({ event, resolve }) => {
	if (building || !event.platform) return resolve(event);

	if (isMachineIngress(event.url.pathname)) {
		// The same per-request env substitution as below, with no read position to carry.
		const session = openDatabaseSession(rawDatabase(event.platform));
		(event.platform as { env: Env }).env = withDatabaseSession(event.platform.env, session);
		const env = event.platform.env;
		let auth: ReturnType<typeof createAuth> | undefined;
		// Built only if a route asks, which none of these do.
		Object.defineProperty(event.locals, 'auth', {
			get: () => (auth ??= createAuth(env, event.request, membershipEventsFor(env))),
			configurable: true
		});
		event.locals.session = null;
		event.locals.user = null;
		event.locals.organisationRole = createCallerRoleResolver(() => Promise.resolve(null));
		return resolve(event);
	}

	// Opened before anything reads, because everything downstream reads through `env.DB` and this is
	// the only place that still holds the raw binding. Substituting here is what moves the entire
	// app onto the nearest replica without a single adapter knowing.
	//
	// From `rawDatabase`, never `env.DB` directly: in development the platform object is shared by
	// every request, so `env.DB` is the *previous* request's session rather than the binding. See
	// `session.ts` — reading it here is what made every request after the first 500.
	const session = openDatabaseSession(
		rawDatabase(event.platform),
		event.cookies.get(D1_BOOKMARK_COOKIE)
	);

	// SvelteKit types `platform` readonly to discourage writing into the Worker's environment, which
	// is shared by every request in the isolate. That hazard is real and is exactly what
	// `withDatabaseSession` avoids: it returns a new env rather than mutating the existing one. What
	// is replaced here is the reference held by the per-request `platform` literal
	// (adapter-cloudflare `files/worker.js:101`), so the substitution cannot outlive this request.
	(event.platform as { env: Env }).env = withDatabaseSession(event.platform.env, session);

	// Told when a member is removed, so their live sockets on the organisation's agents close at
	// once (agents stage 8). Both instances get it: whichever serves the removal must say so.
	const auth = createAuth(
		event.platform.env,
		event.request,
		membershipEventsFor(event.platform.env)
	);
	const result = await auth.api.getSession({ headers: event.request.headers });

	event.locals.auth = auth;
	event.locals.session = result?.session ?? null;
	event.locals.user = result?.user ?? null;

	// Prepared, not resolved. Public routes never ask and so never pay; a route under /app asks as
	// many times as it likes and pays once (ADR 0003). Once the session carries the role, that once
	// becomes never.
	//
	// The lookup behind it is one indexed row on `base_auth_member`. It used to be Better Auth's
	// `getActiveMemberRole`, whose middleware re-proved identity first — the four extra queries
	// measured in docs/diag/fetch trace 4.png.
	const activeOrganisationId = event.locals.session?.activeOrganizationId ?? null;
	const userId = event.locals.user?.id ?? null;
	const members = createMembershipReader(session);
	event.locals.organisationRole = createCallerRoleResolver(
		activeOrganisationId && userId
			? () => members.roleOf(activeOrganisationId, userId)
			: () => Promise.resolve(null),
		event.locals.session?.activeOrganizationRole
	);

	const response = await resolve(event);

	// After resolve: the read position only exists once the queries have actually run.
	appendBookmarkCookie(response, session, event.url.protocol === 'https:');

	return response;
};
