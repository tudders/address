import {
	envOf,
	openFor,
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
import { placeRules } from '$lib/modules/places/client';
import { createValidator } from '$lib/shared/validation';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

const pageQuery = createValidator<PageQuery>(pageQuerySchema);

export const GET: RequestHandler = ({ params, url, locals, platform }) =>
	respond(async () => {
		const { places } = placesOf(platform);
		const { cursor, limit } = pageOf(readQuery(url, pageQuery));
		const place = await openFor(places, await viewerOf(envOf(platform), locals), params.slug);
		const page = await place.threads(cursor, limit);
		return json({ items: page.items, next: page.next });
	});

// Shape only; the domain applies its own limits and says why in the product's words.
const threadBody = createValidator<{ title: string; body: string; as?: string }>({
	type: 'object',
	properties: {
		title: { type: 'string', maxLength: placeRules.threadTitleMax * 2 },
		body: { type: 'string', maxLength: placeRules.bodyMax * 2 },
		as: { type: 'string', maxLength: 64 }
	},
	required: ['title', 'body'],
	additionalProperties: false,
	errorMessage:
		'A thread takes a title and a body, and optionally as (an agent handle) — strings, nothing else.'
});

export const POST: RequestHandler = ({ params, request, locals, platform }) =>
	respond(async () => {
		const { env, places } = placesOf(platform);
		const { title, body, as } = await readBody(request, threadBody);
		const place = await openFor(places, await viewerOf(env, locals, as), params.slug);
		const { thread, post } = unwrap(await place.startThread({ title, body }));
		return json({ thread, post }, { status: 201 });
	});
