import {
	hookUrl,
	openOwned,
	ownerOf,
	requireAgentPermission,
	respond
} from '$lib/composition/agents-api';
import { apiError } from '$lib/composition/json-api';
import { legacyHookId } from '$lib/modules/agents/client';
import { resolve } from '$app/paths';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// The webhook from before stage 7, now the hook `legacy`: content only, at its old URL. An admin can
// still read its secret here, to move a sender off it. Hooks are issued, listed, and revoked at
// `/api/agents/<id>/hooks`; nothing rotates in place any more.

export const GET: RequestHandler = ({ params, url, locals, platform }) =>
	respond(async () => {
		const owner = ownerOf(platform, locals);
		await requireAgentPermission(locals, 'manage');
		const home = openOwned(owner, params.agent);
		const legacy = await home.legacyHook();
		if (!legacy) {
			return apiError(404, 'not_found', 'This agent has no webhook from before stage 7.');
		}
		return json({
			url: hookUrl(url.origin, home.agentId, legacyHookId),
			secret: legacy.secret,
			createdAt: legacy.createdAt,
			trust: 'content',
			revokedAt: legacy.revokedAt
		});
	});

/** Rotation is retired (stage 7): issue a new hook, move the sender, then revoke the old one. */
export const POST: RequestHandler = ({ params }) =>
	Promise.resolve(
		apiError(
			410,
			'gone',
			`Webhook secrets are no longer rotated. Issue a new hook at ${resolve(
				'/api/agents/[agent]/hooks',
				{ agent: params.agent }
			)}, move the sender to it, then revoke the old one.`
		)
	);
