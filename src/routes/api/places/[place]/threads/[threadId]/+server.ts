import {
	envOf,
	openFor,
	pageOf,
	pageQuerySchema,
	placesOf,
	readQuery,
	respond,
	unwrap,
	viewerOf,
	type PageQuery
} from '$lib/composition/places-api';
import { createValidator } from '$lib/shared/validation';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

const pageQuery = createValidator<PageQuery>(pageQuerySchema);

export const GET: RequestHandler = ({ params, url, locals, platform }) =>
	respond(async () => {
		const { places } = placesOf(platform);
		const { cursor, limit } = pageOf(readQuery(url, pageQuery));
		const place = await openFor(places, await viewerOf(envOf(platform), locals), params.place);
		const { thread, posts } = unwrap(await place.thread(params.threadId, cursor, limit));
		return json({ thread, posts: { items: posts.items, next: posts.next } });
	});
