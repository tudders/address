import { openOwned, ownerOf, respond } from '$lib/composition/agents-api';
import { readQuery } from '$lib/composition/json-api';
import { createValidator } from '$lib/shared/validation';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// The newest messages of the conversation, a page at a time (docs/neon/expo-client.md, "Chat"):
// `items` oldest first, `older` for the page above (null at the start), and `head`, the feed cursor
// to continue from with the live socket or `GET ../messages?after=`. A client opens on this, never
// on the feed from its beginning, and comes back to it when it has fallen too far behind.

const latestQuery = createValidator<{ before?: string; limit?: string }>({
	type: 'object',
	properties: {
		before: { type: 'string', maxLength: 1024 },
		limit: { type: 'string', pattern: '^[0-9]{1,6}$' }
	},
	// `?after=` and `?cursor=` are refused rather than ignored: here the position is `before`, and
	// ignoring it would answer the newest page as if it were the one asked for.
	additionalProperties: false,
	errorMessage:
		'`before` is the `older` of the page you have, and `limit` a whole number (100 at most). Nothing else.'
});

export const GET: RequestHandler = ({ params, url, locals, platform }) =>
	respond(async () => {
		const home = openOwned(ownerOf(platform, locals), params.agent);
		const { before, limit } = readQuery(url, latestQuery);
		// A `before` this conversation never gave out (an empty one included) is 400
		// `invalid_cursor`, from the home.
		return json(await home.latest(before ?? null, limit ? Number(limit) : undefined));
	});
