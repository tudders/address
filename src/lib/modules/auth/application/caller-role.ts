// Resolving "what may this person do here" at most once per request.
//
// ADR 0003 makes sections own their data, which means several loads run in parallel on one request.
// If each of them establishes the caller's role independently, identity gets proved once per
// section — the exact multiplication the ADR exists to prevent, and visible in
// docs/diag/fetch people.png as the same member row read five times.
//
// So the role is resolved here, once, and read from `event.locals` everywhere else.

import { isOrganisationRole, type OrganisationRole } from '../domain/role';

/** Resolves the caller's role in the active organisation. Safe to call any number of times. */
export type CallerRoleResolver = () => Promise<OrganisationRole | null>;

/**
 * How the role is fetched when the session does not already carry it. A function rather than a port,
 * because the caller supplies the organisation and the user — the resolver only cares that asking
 * twice costs once.
 *
 * It used to be Better Auth's `getActiveMemberRole`, which runs `orgMiddleware` +
 * `orgSessionMiddleware` before its own lookup: roughly four queries to read one row. It is now one
 * indexed row from `MembershipReader.roleOf`.
 */
export type CallerRoleLookup = () => Promise<OrganisationRole | null>;

export function createCallerRoleResolver(
	lookup: CallerRoleLookup,
	sessionRole?: unknown
): CallerRoleResolver {
	// The session already carries the role: no lookup at any point in the request. This is the path
	// that makes authorisation free regardless of where in the world the request landed, and the
	// reason the resolver takes the session value rather than reading it at each call site.
	if (isOrganisationRole(sessionRole)) {
		const role = sessionRole;
		return () => Promise.resolve(role);
	}

	// Otherwise one lookup, memoised as a *promise* rather than a value. Parallel sections ask at
	// the same moment, before any of them has an answer; caching the resolved value would still let
	// every one of them start its own lookup, which is the bug this whole file is about.
	let pending: Promise<OrganisationRole | null> | null = null;
	return () => (pending ??= lookup());
}
