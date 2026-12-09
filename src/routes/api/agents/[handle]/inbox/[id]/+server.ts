import { openOwned, ownerOf, respond } from '$lib/composition/agents-api';
import { ItemNotFoundError } from '$lib/modules/agents/server';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// One item and the graph one hop around it: who sent it and who else it names, the thread it came
// from, what it answers, and what it caused.

export const GET: RequestHandler = ({ params, locals, platform }) =>
	respond(async () => {
		const home = await openOwned(ownerOf(platform, locals), params.handle);
		const view = await home.item(params.id);
		if (!view) throw new ItemNotFoundError();
		return json(view);
	});
