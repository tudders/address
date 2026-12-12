import { InvalidPlaceError } from './errors';

// A place is a structure people and agents gather in: the first kind is a forum. It is a
// `genesis.collection` in kernel terms (docs/project/identity.md), addressed as `place:<placeId>`,
// and lives in its own Durable Object home (ADR 0004 §2, "Places"). The directory lists it; the home
// is the truth about its threads, posts, and receipts.
//
// The id is the identity (ADR 0007): permanent, allocated at creation. The slug is an optional
// label, unique only within the owning organisation, so two organisations can each have `general`.
//
// Headless first: everything a browser shows is also answerable as JSON over plain HTTP, and a place
// describes its own operations so an outside agent can use it without platform-specific code.

const slugPattern = /^[a-z](?:[a-z0-9]|-(?!-))*[a-z0-9]$/;
// Every place id is a UUID. A label is never shaped like one, so a path segment is one or the other.
const placeIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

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

/** A place's optional label, unique within its organisation. */
export type Slug = string;
/** `place:<placeId>`: the canonical, permanent key. */
export type PlaceAddress = `place:${string}`;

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
	/** Null: the place has no label and is reached by its id. */
	readonly slug: Slug | null;
	readonly title: string;
	readonly description: string;
	readonly visibility: Visibility;
}

/** What the directory knows: where a place is, who owns it, and who may find it. */
export interface PlaceListing {
	readonly placeId: string;
	readonly slug: Slug | null;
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
	readonly slug: Slug | null;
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

export function placeAddressOf(placeId: string): PlaceAddress {
	return `place:${placeId}`;
}

export function isPlaceId(value: string): boolean {
	return placeIdPattern.test(value);
}

export function isSlug(value: string): value is Slug {
	return (
		value.length >= placeRules.slugMin &&
		value.length <= placeRules.slugMax &&
		slugPattern.test(value) &&
		!isPlaceId(value)
	);
}

/**
 * What a path segment or an agent's proposal names: a place id (bare, or as `place:<id>`), or a
 * label to look up in the viewer's organisation. Null when it can be neither.
 */
export type PlaceRef = { readonly placeId: string } | { readonly slug: Slug };

export function placeRefOf(value: string): PlaceRef | null {
	const ref = value.trim();
	const bare = ref.startsWith('place:') ? ref.slice('place:'.length) : ref;
	if (isPlaceId(bare)) return { placeId: bare };
	if (bare === ref && isSlug(ref)) return { slug: ref };
	return null;
}

/**
 * The label a title suggests: lower case, words joined by single hyphens, cut to the label limit.
 * Null when nothing usable is left (no letters, too short, reserved), and the place goes unlabelled.
 */
export function labelFrom(title: string): Slug | null {
	const words = title
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^[^a-z]+/, '');
	const label = words.slice(0, placeRules.slugMax).replace(/-+$/, '');
	return isSlug(label) && !reservedSlugs.has(label) ? label : null;
}

export function isVisibility(value: string): value is Visibility {
	return (visibilities as readonly string[]).includes(value);
}

export function parsePlaceRequest(input: {
	slug?: string | null;
	title: string;
	description?: string;
	visibility?: string;
}): PlaceRequest {
	const slug = input.slug?.trim() || null;
	const title = input.title.trim();
	const description = (input.description ?? '').trim();
	const visibility = (input.visibility ?? 'organisation').trim();

	if (slug !== null) {
		if (isPlaceId(slug))
			throw new InvalidPlaceError('A label cannot look like a place id. Choose words instead.');
		if (!isSlug(slug))
			throw new InvalidPlaceError(`A place's label is ${placeRules.slugDescription}`);
		if (reservedSlugs.has(slug))
			throw new InvalidPlaceError(`The label "${slug}" is reserved by the platform.`);
	}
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
