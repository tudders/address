import { openOwned, ownerOf, respond } from '$lib/composition/agents-api';
import { pageOf, pageQuerySchema, readQuery, type PageQuery } from '$lib/composition/json-api';
import { createValidator } from '$lib/shared/validation';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// The agent's receipts, newest first: "how did this happen?". Keyset-paged, because a trail only
// ever grows.

const pageQuery = createValidator<PageQuery>(pageQuerySchema);

export const GET: RequestHandler = ({ params, url, locals, platform }) =>
	respond(async () => {
		const home = await openOwned(ownerOf(platform, locals), params.handle);
		const { cursor, limit } = pageOf(readQuery(url, pageQuery));
		return json(await home.trail(cursor, limit));
	});
