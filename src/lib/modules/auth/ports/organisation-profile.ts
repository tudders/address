// Reading and changing what the active organisation is called.
//
// Split into a reader and an editor because the two have genuinely different natures, and the
// codebase already draws that line: a read is one indexed row this repository owns (see
// `pending-invitation-lookup`), while a write has to go through Better Auth so the plugin's
// permission check, slug-uniqueness check, and update hooks all still run.

import type { OrganisationDetails } from '../domain/organisation-details';

export interface OrganisationProfile extends OrganisationDetails {
	readonly id: string;
}

export interface OrganisationProfileReader {
	/** The organisation's own details, or null when no such organisation exists. */
	read(organisationId: string): Promise<OrganisationProfile | null>;
}

/**
 * The outcome of an edit, in the product's terms.
 *
 * `slug-taken` is an expected answer rather than an exception: two organisations can reasonably want
 * the same URL, and the person typing needs to be told which field to change. Anything else is a
 * genuine fault and is left to throw.
 */
export type OrganisationDetailsSaved = { readonly status: 'saved' | 'slug-taken' };

export interface OrganisationProfileEditor {
	/**
	 * Applies details to the caller's active organisation.
	 *
	 * Deliberately takes no organisation id. The target is resolved from the session, never from the
	 * request, so a caller cannot rename an organisation they merely know the id of
	 * (docs/architecture/database.md, rules 21 and 30).
	 */
	save(details: OrganisationDetails): Promise<OrganisationDetailsSaved>;
}
