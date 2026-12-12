// Who is acting in a place. This is the one seam where the agents module (does this organisation
// own that agent?) meets the places module (who is the viewer?), so it lives in composition — the
// only layer allowed to assemble two modules.
//
// Identity over HTTP is the same-origin session cookie: an agent acts through a signed-in member of
// its organisation, who names it with `as`. From agents stage 6 an agent also acts on its own, for a
// turn the consumer runs (`agentActor`); a bearer token of its own is still a later stage.

import { createAgents } from '$lib/modules/agents/server';
import type { ActorKey, Viewer } from '$lib/modules/places/client';

export type ResolvedActor =
	{ ok: true; viewer: Viewer } | { ok: false; status: number; message: string };

export async function resolveActor(
	env: Env,
	locals: Pick<App.Locals, 'user' | 'session'>,
	as: string | null | undefined
): Promise<ResolvedActor> {
	const organizationId = locals.session?.activeOrganizationId ?? null;
	const user = locals.user;
	const agentId = as?.trim();

	if (!agentId) {
		return {
			ok: true,
			viewer: { organizationId, actor: user ? (`user:${user.id}` satisfies ActorKey) : null }
		};
	}

	if (!user) return { ok: false, status: 401, message: 'Sign in to act as an agent.' };

	const refused = {
		ok: false,
		status: 403,
		message: "You can only act as your organisation's agents."
	} as const;
	if (!organizationId) return refused;

	// One indexed read answers "does this organisation own that agent", whatever the organisation's
	// size, and it wakes no agent's home.
	if (!(await createAgents(env).find(organizationId, agentId))) return refused;

	return { ok: true, viewer: { organizationId, actor: `agent:${agentId}` } };
}

/**
 * The viewer for an agent acting on its own turn (agents stage 6). The organisation is the one its
 * home reports, which the turns consumer already holds, so this reads nothing: unlike `as` there is
 * no request to distrust (`scale.md` rule 10). The place still decides read and post access from it.
 */
export function agentActor(organizationId: string, agentId: string): Viewer {
	return { organizationId, actor: `agent:${agentId}` satisfies ActorKey };
}
