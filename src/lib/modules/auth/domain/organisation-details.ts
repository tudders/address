// What an organisation is called, in the product's own words.
//
// The route already validates shape and length with Cabidela at the boundary. This file decides
// *meaning*: what counts as a name a person actually typed, and what the slug for it should be. The
// split is the same one `safeRedirect` makes — a schema can say "a string of at most 80 characters",
// only the domain can say "a name made entirely of punctuation is not a name".
//
// The slug is normalised rather than rejected. It is derived data, and refusing 'Acme Widgets'
// teaches the user a rule where applying it silently would have been kinder and just as correct.

export interface OrganisationDetails {
	readonly name: string;
	readonly slug: string;
}

export const organisationNameMaxLength = 80;
export const organisationSlugMaxLength = 48;

// A name is rendered into pages and can reach a header; a control character in one is never
// deliberate. Scanned by code point rather than matched by a regex: writing the range as a literal
// puts real control bytes in this file, and writing it as an escape invites the next editor to
// paste one back. Tab, newline, and carriage return still reach here, but whitespace normalisation
// has already turned them into spaces, so what this catches is the genuinely inexplicable.
function hasControlCharacter(value: string): boolean {
	for (const character of value) {
		const code = character.codePointAt(0) ?? 0;
		if (code < 32 || (code >= 127 && code <= 159)) return true;
	}
	return false;
}

/**
 * The slug form of any text: lowercase, alphanumeric, hyphen-separated.
 *
 * Returns an empty string when there is nothing sluggable, which the caller must treat as a refusal
 * rather than writing an empty slug into a unique, not-null column.
 */
export function toOrganisationSlug(value: string): string {
	const slug = value
		.toLowerCase()
		// Apostrophes are dropped rather than separated: "Sam's Studio" is two words, not three.
		.replace(/['’]/g, '')
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');

	// Trimmed again after the cut: truncation can land mid-separator and leave a trailing hyphen.
	return slug.slice(0, organisationSlugMaxLength).replace(/-+$/g, '');
}

export type OrganisationDetailsDecision =
	| { readonly ok: true; readonly value: OrganisationDetails }
	| { readonly ok: false; readonly problem: string };

/** Reads submitted organisation details, or says why they are not usable. */
export function readOrganisationDetails(input: {
	name: string;
	slug: string;
}): OrganisationDetailsDecision {
	const name = input.name.trim().replace(/\s+/g, ' ');

	if (name.length === 0) {
		return { ok: false, problem: 'Give the organisation a name.' };
	}
	if (name.length > organisationNameMaxLength) {
		return {
			ok: false,
			problem: `Keep the name to ${organisationNameMaxLength} characters or fewer.`
		};
	}
	if (hasControlCharacter(name)) {
		return { ok: false, problem: 'The name contains characters that cannot be used.' };
	}

	// An empty slug field means "derive it", not "clear it": the column is unique and not-null, and
	// deriving from the name is what creating an organisation already does.
	const slug = toOrganisationSlug(input.slug.trim() || name);
	if (slug.length === 0) {
		return { ok: false, problem: 'Use at least one letter or number in the name or the URL.' };
	}

	return { ok: true, value: { name, slug } };
}
