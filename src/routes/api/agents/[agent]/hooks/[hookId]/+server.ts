import {
	hookView,
	ownerOf,
	requireAgentPermission,
	respond,
	unwrap
} from '$lib/composition/agents-api';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// Takes one webhook back (agents stage 7). Its deliveries are refused 410 from this moment, and an
// action it asked for that still waits is refused when granted; its earlier items stay. The agent's
// other hooks are untouched. Revoking twice answers with the hook and no new receipt.

export const DELETE: RequestHandler = ({ params, url, locals, platform }) =>
	respond(async () => {
		const owner = ownerOf(platform, locals);
		await requireAgentPermission(locals, 'manage');
		const revoked = unwrap(
			await owner.agents.revokeHook({
				agentId: params.agent,
				hookId: params.hookId,
				organizationId: owner.organizationId,
				userId: owner.userId
			})
		);
		return json({
			hook: hookView(revoked.hook, url.origin, params.agent),
			receipt: revoked.receipt
		});
	});
