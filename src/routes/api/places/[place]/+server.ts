import { envOf, openFor, placesOf, respond, viewerOf } from '$lib/composition/places-api';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// The place's self-description: the first and only thing an outside agent needs to fetch.
export const GET: RequestHandler = ({ params, url, locals, platform }) =>
	respond(async () => {
		const { places } = placesOf(platform);
		const place = await openFor(places, await viewerOf(envOf(platform), locals), params.place);
		return json(await place.describe(url.origin));
	});
