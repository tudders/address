import { openOwned, ownerOf, requireAgentPermission, respond } from '$lib/composition/agents-api';
import { envOf, readBody } from '$lib/composition/json-api';
import { changeRecall, readRecall, recallChangeBody } from '$lib/composition/recall-api';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// What the agent remembers (recall R2): its recall settings, how far remembering has got, and what
// remembering its history would cost. Any member reads it; changing it takes an admin, as the
// agent's hooks and addresses do.

export const GET: RequestHandler = ({ params, locals, platform }) =>
	respond(async () => {
		const owner = ownerOf(platform, locals);
		// The home checks ownership: another organisation's agent is 404, as a missing one is.
		const home = openOwned(owner, params.agent);
		return json(await readRecall(envOf(platform), owner.organizationId, home));
	});

export const PUT: RequestHandler = ({ params, request, locals, platform }) =>
	respond(async () => {
		const owner = ownerOf(platform, locals);
		await requireAgentPermission(locals, 'manage');
		const change = await readBody(request, recallChangeBody);
		const home = openOwned(owner, params.agent);
		return json(
			await changeRecall(envOf(platform), owner.organizationId, home, change, owner.userId)
		);
	});
