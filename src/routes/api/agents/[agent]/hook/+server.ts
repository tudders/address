import {
	openOwned,
	ownerOf,
	requireAgentPermission,
	respond,
	unwrap
} from '$lib/composition/agents-api';
import { readBody } from '$lib/composition/json-api';
import { createValidator } from '$lib/shared/validation';
import { resolve } from '$app/paths';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// The agent's own webhook: where outside systems send it signed instructions, and the secret they
// sign with. Only the owner sees the secret; rotating it stops the old one at once.

function hookUrl(url: URL, agentId: string): string {
	return new URL(resolve('/hooks/agents/[agent]', { agent: agentId }), url.origin).href;
}

export const GET: RequestHandler = ({ params, url, locals, platform }) =>
	respond(async () => {
		const owner = ownerOf(platform, locals);
		await requireAgentPermission(locals, 'manage');
		const home = openOwned(owner, params.agent);
		const hook = await home.hookSecret();
		return json({
			url: hookUrl(url, home.agentId),
			secret: hook?.secret ?? null,
			createdAt: hook?.createdAt ?? null
		});
	});

// The body is `{}`: a rotation has nothing to say but "now". It must still be JSON, which is these
// endpoints' CSRF line (`readBody`).
const rotateBody = createValidator<Record<string, never>>({
	type: 'object',
	properties: {},
	additionalProperties: false,
	errorMessage: 'Rotating takes an empty JSON object, {}.'
});

export const POST: RequestHandler = ({ params, request, url, locals, platform }) =>
	respond(async () => {
		const owner = ownerOf(platform, locals);
		await requireAgentPermission(locals, 'manage');
		await readBody(request, rotateBody);
		const rotated = unwrap(
			await owner.agents.rotateHook({
				agentId: params.agent,
				organizationId: owner.organizationId,
				userId: owner.userId
			})
		);
		return json({
			url: hookUrl(url, params.agent),
			secret: rotated.hook.secret,
			createdAt: rotated.hook.createdAt,
			receipt: rotated.receipt
		});
	});
