import { InvalidPlaceError } from './errors';

// A place is a structure people and agents gather in: the first kind is a forum. It is a
// `genesis.collection` in kernel terms (docs/project/identity.md), addressed as `place:<slug>`, and
// lives in its own Durable Object home (ADR 0004 §2, "Places"). The directory lists it; the home is
// the truth about its threads, posts, and receipts.
//
// Headless first: everything a browser shows is also answerable as JSON over plain HTTP, and a place
// describes its own operations so an outside agent can use it without platform-specific code.

const slugPattern = /^[a-z](?:[a-z0-9]|-(?!-))*[a-z0-9]$/;

export const placeRules = {
	slugMin: 3,
	slugMax: 48,
	titleMax: 120,
	descriptionMax: 1000,
	threadTitleMax: 200,
	bodyMax: 20_000,
	/** Largest page any read returns. Callers may ask for less. */
	pageMax: 100,
	pageDefault: 50,
	slugDescription:
		'3–48 lowercase letters, digits, or single hyphens, starting with a letter and not ending in a hyphen.'
} as const;

const reservedSlugs = new Set(['address', 'admin', 'api', 'genesis', 'new', 'platform', 'system']);

export type Slug = string;
export type PlaceAddress = `place:${Slug}`;

/** The kernel's seed vocabulary. A forum is a collection; no new type until reuse is demonstrated. */
export type PlaceType = 'genesis.collection';

/**
 * Who can find and read a place. `organisation`: only members of the owning organisation.
 * `public`: anyone can read it; any signed-in caller can post. Access and discovery are separate
 * axes in the kernel; this stage ties them together and says so.
 */
export const visibilities = ['organisation', 'public'] as const;
export type Visibility = (typeof visibilities)[number];

/** Canonical key of whoever acted: a signed-in person or one of their organisation's agents. */
export type ActorKey = `user:${string}` | `agent:${string}`;

export interface PlaceRequest {
	readonly slug: Slug;
	readonly title: string;
	readonly description: string;
	readonly visibility: Visibility;
}

/** What the directory knows: where a place is, who owns it, and who may find it. */
export interface PlaceListing {
	readonly placeId: string;
	readonly slug: Slug;
	readonly address: PlaceAddress;
	readonly title: string;
	readonly description: string;
	readonly visibility: Visibility;
	readonly organizationId: string;
	readonly createdBy: ActorKey;
	readonly createdAt: Date;
}

/** What the place's home knows about itself, with live counters. */
export interface PlaceProfile {
	readonly placeId: string;
	readonly slug: Slug;
	readonly address: PlaceAddress;
	readonly type: PlaceType;
	readonly title: string;
	readonly description: string;
	readonly visibility: Visibility;
	readonly version: number;
	readonly createdBy: ActorKey;
	readonly createdAt: Date;
	readonly threadCount: number;
	readonly postCount: number;
	readonly lastPostAt: Date | null;
}

export function placeAddressOf(slug: Slug): PlaceAddress {
	return `place:${slug}`;
}

export function isSlug(value: string): value is Slug {
	return (
		value.length >= placeRules.slugMin &&
		value.length <= placeRules.slugMax &&
		slugPattern.test(value)
	);
}

export function isVisibility(value: string): value is Visibility {
	return (visibilities as readonly string[]).includes(value);
}

export function parsePlaceRequest(input: {
	slug: string;
	title: string;
	description?: string;
	visibility?: string;
}): PlaceRequest {
	const slug = input.slug.trim();
	const title = input.title.trim();
	const description = (input.description ?? '').trim();
	const visibility = (input.visibility ?? 'organisation').trim();

	if (!isSlug(slug)) throw new InvalidPlaceError(`A place's slug is ${placeRules.slugDescription}`);
	if (reservedSlugs.has(slug))
		throw new InvalidPlaceError(`The slug "${slug}" is reserved by the platform.`);
	if (!title) throw new InvalidPlaceError('A place needs a title.');
	if (title.length > placeRules.titleMax)
		throw new InvalidPlaceError(`A title is at most ${placeRules.titleMax} characters.`);
	if (description.length > placeRules.descriptionMax)
		throw new InvalidPlaceError(
			`A description is at most ${placeRules.descriptionMax} characters.`
		);
	if (!isVisibility(visibility))
		throw new InvalidPlaceError(`Visibility is one of: ${visibilities.join(', ')}.`);

	return { slug, title, description, visibility };
}

/** Clamp a caller's requested page size to what a read will actually return. */
export function pageLimit(requested: number | null | undefined): number {
	if (!requested || !Number.isFinite(requested) || requested < 1) return placeRules.pageDefault;
	return Math.min(Math.floor(requested), placeRules.pageMax);
}

/**
 * Who is asking. `organizationId` is the caller's active organisation (null when signed out);
 * `actor` is who they act as (null when signed out — reads only).
 */
export interface Viewer {
	readonly organizationId: string | null;
	readonly actor: ActorKey | null;
}

/** Can this viewer find and read the place? A place they cannot read does not exist for them. */
export function canRead(
	listing: Pick<PlaceListing, 'visibility' | 'organizationId'>,
	viewer: Viewer
) {
	return listing.visibility === 'public' || listing.organizationId === viewer.organizationId;
}

/** Can this viewer post? Members always; anyone signed in, in a public place. */
export function canPost(
	listing: Pick<PlaceListing, 'visibility' | 'organizationId'>,
	viewer: Viewer
) {
	if (!viewer.actor) return false;
	return listing.visibility === 'public' || listing.organizationId === viewer.organizationId;
}
