// The agents half of the JSON API (`/api/agents/**`): who the owner is, how an agents refusal
// becomes JSON, and the public shape of a listing. Clients build against docs/neon/expo-client.md.

import { AgentsError, createAgents, statusOf, type Agents } from '$lib/modules/agents/server';
import type { AgentListing } from '$lib/modules/agents/client';

import { apiError, ApiRefusal, envOf, respondWith } from './json-api';

export function respond(work: () => Promise<Response>): Promise<Response> {
	return respondWith(
		'agents api',
		(cause) =>
			cause instanceof AgentsError ? apiError(statusOf(cause), cause.code, cause.message) : null,
		work
	);
}

export interface Owner {
	readonly agents: Agents;
	readonly organizationId: string;
	readonly userId: string;
}

/**
 * Every agents endpoint acts for a signed-in member, on their active organisation's agents. Both
 * come from the session and never from the request.
 */
export function ownerOf(platform: App.Platform | undefined, locals: App.Locals): Owner {
	const env = envOf(platform);
	if (!locals.user) throw new ApiRefusal(401, 'unauthenticated', 'Sign in to manage agents.');
	const organizationId = locals.session?.activeOrganizationId;
	if (!organizationId) {
		throw new ApiRefusal(403, 'no_organisation', 'Choose an organisation before managing agents.');
	}
	return { agents: createAgents(env), organizationId, userId: locals.user.id };
}

/**
 * What a listing looks like on the wire. Internal ids (agent, organisation, user) stay inside: the
 * handle and address are the agent's public identity and are permanent.
 */
export function listingView(listing: AgentListing) {
	return {
		handle: listing.handle,
		address: listing.address,
		name: listing.name,
		purpose: listing.purpose,
		bornAt: listing.bornAt
	};
}

export function unwrap<T>(result: { ok: true; value: T } | { ok: false; error: AgentsError }): T {
	if (!result.ok) throw result.error;
	return result.value;
}

export async function openOwned(owner: Owner, handle: string) {
	const home = await owner.agents.open(owner.organizationId, handle);
	if (!home) throw new ApiRefusal(404, 'not_found', 'No agent with that handle here.');
	return home;
}
