import {
	envOf,
	openFor,
	pageOf,
	pageQuerySchema,
	placesOf,
	readQuery,
	respond,
	viewerOf,
	type PageQuery
} from '$lib/composition/places-api';
import { createValidator } from '$lib/shared/validation';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// Receipts are newest first and not paged yet: `limit` only. A `cursor` is accepted and ignored.
const receiptsQuery = createValidator<PageQuery>(pageQuerySchema);

export const GET: RequestHandler = ({ params, url, locals, platform }) =>
	respond(async () => {
		const { places } = placesOf(platform);
		const { limit } = pageOf(readQuery(url, receiptsQuery));
		const place = await openFor(places, await viewerOf(envOf(platform), locals), params.place);
		return json({ items: await place.receipts(limit) });
	});
