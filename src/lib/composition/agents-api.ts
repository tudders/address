// The agents half of the JSON API (`/api/agents/**`): who the owner is, how an agents refusal
// becomes JSON, and the public shape of a listing. Clients build against docs/neon/expo-client.md.

import {
	AgentsError,
	createAgents,
	statusOf,
	type Agents,
	type IssuedAddress
} from '$lib/modules/agents/server';
import type { AgentListing } from '$lib/modules/agents/client';
import { roleHasPermission } from '$lib/modules/auth/server';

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
 * What changing an agent takes (agents stage 5). Any member may talk to an agent and read it;
 * birthing (`create`), amending (`update`), and its secret and addresses (`manage`) take an admin.
 */
export type AgentAction = 'create' | 'update' | 'manage';

export const adminOnly = 'Only an organisation admin can do that.';

/**
 * Whether the signed-in member may do `action` to the organisation's agents. The role is the
 * session's cached one, else one indexed membership row, and is asked only by these actions.
 */
export async function mayChangeAgents(locals: App.Locals, action: AgentAction): Promise<boolean> {
	const role = await locals.organisationRole();
	return Boolean(role && roleHasPermission(role, { agent: [action] }));
}

/** Refuses with 403 `forbidden` unless the member may do `action`. */
export async function requireAgentPermission(
	locals: App.Locals,
	action: AgentAction
): Promise<void> {
	if (!(await mayChangeAgents(locals, action))) throw new ApiRefusal(403, 'forbidden', adminOnly);
}

/**
 * What a listing looks like on the wire. The agent's id is its identity (ADR 0007) and names it in
 * every URL; organisation and user ids stay inside.
 */
export function listingView(listing: AgentListing) {
	return {
		id: listing.agentId,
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

/** What an issued mail address looks like on the wire, with its full address when mail is on. */
export function addressView(address: IssuedAddress, domain: string | null) {
	return {
		id: address.id,
		email: domain ? `${address.localPart}@${domain}` : null,
		localPart: address.localPart,
		givenTo: address.givenTo,
		label: address.label,
		accept: address.policy.accept,
		sender: address.policy.accept === 'sender' ? address.policy.sender : null,
		until: address.until,
		issuedAt: address.issuedAt,
		revokedAt: address.revokedAt
	};
}

/**
 * The caller's organisation's view of one agent. Reads nothing: the home checks ownership on each
 * read and answers 404 (`AgentNotFoundError`) for another organisation's agent or one never born.
 */
export function openOwned(owner: Owner, agentId: string) {
	const home = owner.agents.open(owner.organizationId, agentId);
	if (!home) throw new ApiRefusal(404, 'not_found', 'No agent with that id here.');
	return home;
}
