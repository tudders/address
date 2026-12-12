import {
	requireAgentPermission,
	openOwned,
	ownerOf,
	respond,
	unwrap
} from '$lib/composition/agents-api';
import { readBody } from '$lib/composition/json-api';
import { agentRules, type AgentProfile } from '$lib/modules/agents/client';
import { createValidator } from '$lib/shared/validation';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// One agent's profile, read from and changed in its home.

/** The agent's id is its identity (ADR 0007); its address is `agent:<id>`. */
function profileView(profile: AgentProfile) {
	return {
		id: profile.agentId,
		address: profile.address,
		name: profile.name,
		purpose: profile.purpose,
		discoverable: profile.discoverable,
		version: profile.version,
		bornAt: profile.bornAt
	};
}

export const GET: RequestHandler = ({ params, locals, platform }) =>
	respond(async () => {
		const home = openOwned(ownerOf(platform, locals), params.agent);
		// The home checks ownership: another organisation's agent is 404, as a missing one is.
		const profile = await home.profile();
		return json({ profile: profileView(profile) });
	});

// Shape only. The id is absent on purpose: identity is permanent, so sending one is refused like
// any other unknown field.
const amendBody = createValidator<{ name?: string; purpose?: string; discoverable?: boolean }>({
	type: 'object',
	properties: {
		name: { type: 'string', maxLength: agentRules.nameMax * 2 },
		purpose: { type: 'string', maxLength: agentRules.purposeMax * 2 },
		discoverable: { type: 'boolean' }
	},
	additionalProperties: false,
	errorMessage:
		'An agent can change its name and purpose (strings) and discoverable (true or false), nothing else.'
});

export const PATCH: RequestHandler = ({ params, request, locals, platform }) =>
	respond(async () => {
		const owner = ownerOf(platform, locals);
		await requireAgentPermission(locals, 'update');
		const body = await readBody(request, amendBody);
		const amended = unwrap(
			await owner.agents.amend({
				...body,
				agentId: params.agent,
				organizationId: owner.organizationId,
				userId: owner.userId
			})
		);
		return json({ profile: profileView(amended.profile), receipt: amended.receipt });
	});
