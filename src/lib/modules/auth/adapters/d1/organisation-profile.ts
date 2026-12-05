// Reads the organisation row directly rather than asking Better Auth.
//
// The plugin's equivalent is `getFullOrganization`, which runs `orgMiddleware` and returns the
// members and invitations alongside the row. For a settings page that wants a name and a slug that
// is several round trips to answer a question one primary-key lookup answers — and the measured cost
// of exactly that middleware is what took this page (then `/app/admin`) from 6 queries back to 10
// (docs/diag/fetch trace 4.png).
//
// Safe to read directly because there is nothing session-shaped in the answer: the caller has
// already been authorised, and the id comes from their own session.

import { getDb } from '$lib/platform/database/client';
import { eq } from 'drizzle-orm';
import { base_auth_organization } from '../better-auth/schema.generated';
import type {
	OrganisationProfile,
	OrganisationProfileReader
} from '../../ports/organisation-profile';

export function createOrganisationProfileReader(
	d1: D1Database | D1DatabaseSession
): OrganisationProfileReader {
	const db = getDb(d1, { base_auth_organization });

	return {
		async read(organisationId: string): Promise<OrganisationProfile | null> {
			const rows = await db
				.select({
					id: base_auth_organization.id,
					name: base_auth_organization.name,
					slug: base_auth_organization.slug
				})
				.from(base_auth_organization)
				.where(eq(base_auth_organization.id, organisationId))
				.limit(1);

			return rows[0] ?? null;
		}
	};
}
