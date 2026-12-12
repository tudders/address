import {
	requireAgentPermission,
	addressView,
	ownerOf,
	respond,
	unwrap
} from '$lib/composition/agents-api';
import { envOf } from '$lib/composition/json-api';
import { agentEmailDomain } from '$lib/modules/agents/server';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// Takes one address back (ADR 0007). Mail to it is turned away from this moment; the agent's other
// addresses are untouched. Revoking twice answers with the first revocation and no new receipt.

export const DELETE: RequestHandler = ({ params, locals, platform }) =>
	respond(async () => {
		const owner = ownerOf(platform, locals);
		await requireAgentPermission(locals, 'manage');
		const revoked = unwrap(
			await owner.agents.revokeAddress({
				agentId: params.agent,
				addressId: params.addressId,
				organizationId: owner.organizationId,
				userId: owner.userId
			})
		);
		return json({
			address: addressView(revoked.address, agentEmailDomain(envOf(platform))),
			receipt: revoked.receipt
		});
	});
