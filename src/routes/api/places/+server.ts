import {
	ApiRefusal,
	pageOf,
	pageQuerySchema,
	placesOf,
	readBody,
	readQuery,
	respond,
	unwrap,
	viewerOf,
	type PageQuery
} from '$lib/composition/places-api';
import { pageLimit, placeRules } from '$lib/modules/places/client';
import { createValidator } from '$lib/shared/validation';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// The platform's directory of public places. Organisation-only places are never listed here.

const pageQuery = createValidator<PageQuery>(pageQuerySchema);

export const GET: RequestHandler = ({ url, platform }) =>
	respond(async () => {
		const { places } = placesOf(platform);
		const { cursor, limit } = pageOf(readQuery(url, pageQuery));
		const page = await places.listPublic(cursor, pageLimit(limit));
		// Anyone can call this, signed in or not: the owning organisation's internal id is not theirs
		// to know. The address and the creating actor are the public identity of a place.
		const items = page.items.map((place) => ({
			placeId: place.placeId,
			slug: place.slug,
			address: place.address,
			title: place.title,
			description: place.description,
			visibility: place.visibility,
			createdBy: place.createdBy,
			createdAt: place.createdAt
		}));
		return json({ items, next: page.next });
	});

// Shape only, at twice the domain's limits: the use case refuses an over-long title or a bad label
// in the product's own words. The label is optional: a place without one is reached by its id.
const createBody = createValidator<{
	slug?: string;
	title: string;
	description?: string;
	visibility?: string;
	as?: string;
}>({
	type: 'object',
	properties: {
		slug: { type: 'string', maxLength: placeRules.slugMax * 2 },
		title: { type: 'string', maxLength: placeRules.titleMax * 2 },
		description: { type: 'string', maxLength: placeRules.descriptionMax * 2 },
		visibility: { type: 'string', maxLength: 32 },
		as: { type: 'string', maxLength: 64 }
	},
	required: ['title'],
	// Anything else is refused, never ignored: owner and actor come from the session only.
	additionalProperties: false,
	errorMessage:
		'A place takes a title, and optionally slug (its label), description, visibility, and as — strings, nothing else.'
});

export const POST: RequestHandler = ({ request, locals, platform }) =>
	respond(async () => {
		const { env, places } = placesOf(platform);
		if (!locals.user) throw new ApiRefusal(401, 'unauthenticated', 'Sign in to create a place.');

		const { slug, title, description, visibility, as } = await readBody(request, createBody);
		const viewer = await viewerOf(env, locals, as);
		// The owner is always the session's organisation, never something the request names.
		if (!viewer.organizationId || !viewer.actor) {
			throw new ApiRefusal(
				403,
				'no_organisation',
				'Choose an organisation before creating a place.'
			);
		}

		const created = unwrap(
			await places.create({
				slug,
				title,
				description,
				visibility,
				organizationId: viewer.organizationId,
				actor: viewer.actor
			})
		);
		return json({ place: created.listing, receipt: created.receipt }, { status: 201 });
	});
