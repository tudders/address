import {
	keyHolderOf,
	modelKeyOf,
	modelKeyView,
	refusalOf,
	requireConnectionPermission,
	respond
} from '$lib/composition/model-keys-api';
import { ApiRefusal } from '$lib/composition/json-api';
import { rekeyAgents } from '$lib/composition/thinking';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// Revoking a model key (Q12.1), as the web Integrations page does it: integrations destroys the
// credential and keeps the row as `revoked`; then every agent of the organisation thinking on it
// drops its sealed copy, and the key's kept model list is forgotten (`rekeyAgents`). Idempotent: a
// repeat answers the same and tells the agents again, which is how an admin finishes a revoke whose
// agents could not all be told.

export const DELETE: RequestHandler = ({ params, locals, platform }) =>
	respond(async () => {
		const holder = keyHolderOf(platform, locals);
		await requireConnectionPermission(locals, 'revoke');
		await modelKeyOf(holder, params.connectionId);

		const revoked = await holder.integrations.revoke({
			organizationId: holder.organizationId,
			connectionId: params.connectionId
		});
		if (!revoked.ok) throw refusalOf(revoked.error);

		let agents: number;
		try {
			agents = await rekeyAgents(holder.env, holder.organizationId, revoked.value.id, 'revoked');
		} catch (cause) {
			console.error('model keys api: could not tell agents about a revoked key', cause);
			throw new ApiRefusal(
				503,
				'agents_unreachable',
				`Revoked ${revoked.value.displayName}, but some agents could not be told and may still use it. Revoke it again to finish.`
			);
		}
		return json({ key: modelKeyView(revoked.value, holder), agents });
	});
