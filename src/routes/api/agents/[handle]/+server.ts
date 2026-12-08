import { openOwned, ownerOf, respond, unwrap } from '$lib/composition/agents-api';
import { ApiRefusal, readBody } from '$lib/composition/json-api';
import { handleRules, type AgentProfile } from '$lib/modules/agents/client';
import { createValidator } from '$lib/shared/validation';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// One agent's profile, read from and changed in its home.

/** The internal agent id stays inside. The handle and address are the public identity. */
function profileView(profile: AgentProfile) {
	return {
		handle: profile.handle,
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
		const home = await openOwned(ownerOf(platform, locals), params.handle);
		const profile = await home.profile();
		// Listed in the directory but with no profile in its home: the two stores disagree, and that
		// is transient, not "not found".
		if (!profile) {
			throw new ApiRefusal(503, 'home_unavailable', "The agent's home could not be opened.");
		}
		return json({ profile: profileView(profile) });
	});

// Shape only. The handle is absent on purpose: addresses are permanent, so sending one is refused
// like any other unknown field.
const amendBody = createValidator<{ name?: string; purpose?: string; discoverable?: boolean }>({
	type: 'object',
	properties: {
		name: { type: 'string', maxLength: handleRules.nameMax * 2 },
		purpose: { type: 'string', maxLength: handleRules.purposeMax * 2 },
		discoverable: { type: 'boolean' }
	},
	additionalProperties: false,
	errorMessage:
		'An agent can change its name and purpose (strings) and discoverable (true or false), nothing else. The handle never changes.'
});

export const PATCH: RequestHandler = ({ params, request, locals, platform }) =>
	respond(async () => {
		const owner = ownerOf(platform, locals);
		const body = await readBody(request, amendBody);
		const amended = unwrap(
			await owner.agents.amend({
				...body,
				handle: params.handle,
				organizationId: owner.organizationId,
				userId: owner.userId
			})
		);
		return json({ profile: profileView(amended.profile), receipt: amended.receipt });
	});
