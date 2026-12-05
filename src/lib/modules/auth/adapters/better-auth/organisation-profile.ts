// Writes organisation details through Better Auth's own endpoint.
//
// The write goes through the plugin rather than to the table for three reasons that a direct UPDATE
// would silently drop: the endpoint checks `organization: ['update']` against the caller's
// membership, it rejects a slug another organisation already holds, and it runs whatever
// `organizationHooks` are configured. It also takes the organisation from the session when the body
// does not name one, which is exactly the behaviour the port promises.

import type { OrganisationDetails } from '../../domain/organisation-details';
import type {
	OrganisationDetailsSaved,
	OrganisationProfileEditor
} from '../../ports/organisation-profile';
import type { Auth } from './create-auth';

// The plugin reports a taken slug as a 400 carrying this message. Matched on shape rather than the
// exact sentence so a wording change upstream degrades to "unknown failure" — which throws and is
// visible — instead of quietly becoming "saved".
function isSlugTaken(cause: unknown): boolean {
	const message = cause instanceof Error ? cause.message : String(cause);
	return /slug/i.test(message) && /taken|exists|unique/i.test(message);
}

export function createOrganisationProfileEditor(
	auth: Auth,
	headers: Headers
): OrganisationProfileEditor {
	return {
		async save(details: OrganisationDetails): Promise<OrganisationDetailsSaved> {
			try {
				await auth.api.updateOrganization({
					headers,
					body: { data: { name: details.name, slug: details.slug } }
				});
			} catch (cause) {
				if (isSlugTaken(cause)) return { status: 'slug-taken' };
				throw cause;
			}

			return { status: 'saved' };
		}
	};
}
