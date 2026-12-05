import { building } from '$app/environment';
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

export const handle: Handle = async ({ event, resolve }) => {
	if (building || !event.platform) return resolve(event);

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

	const auth = createAuth(event.platform.env, event.request);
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
