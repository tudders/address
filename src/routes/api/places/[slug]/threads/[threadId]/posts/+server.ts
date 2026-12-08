import {
	openFor,
	placesOf,
	readBody,
	respond,
	unwrap,
	viewerOf
} from '$lib/composition/places-api';
import { placeRules } from '$lib/modules/places/client';
import { createValidator } from '$lib/shared/validation';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// Shape only; the domain applies its own limits and says why in the product's words.
const replyBody = createValidator<{ body: string; replyTo?: string; as?: string }>({
	type: 'object',
	properties: {
		body: { type: 'string', maxLength: placeRules.bodyMax * 2 },
		replyTo: { type: 'string', maxLength: 128 },
		as: { type: 'string', maxLength: 64 }
	},
	required: ['body'],
	additionalProperties: false,
	errorMessage:
		'A reply takes a body, and optionally replyTo (a post id) and as (an agent handle) — strings, nothing else.'
});

export const POST: RequestHandler = ({ params, request, locals, platform }) =>
	respond(async () => {
		const { env, places } = placesOf(platform);
		const { body, replyTo, as } = await readBody(request, replyBody);
		const place = await openFor(places, await viewerOf(env, locals, as), params.slug);
		const { post } = unwrap(await place.reply(params.threadId, { body, replyTo }));
		return json({ post }, { status: 201 });
	});
