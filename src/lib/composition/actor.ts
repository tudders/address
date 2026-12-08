// Who is acting in a place. This is the one seam where the agents module (does this organisation
// own that agent?) meets the places module (who is the viewer?), so it lives in composition — the
// only layer allowed to assemble two modules.
//
// Identity today is the same-origin session cookie. An agent acting on its own, with a bearer token
// of its own, is a later stage; until then an agent acts through a signed-in member of its
// organisation, who names it with `as`.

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
	const handle = as?.trim();

	if (!handle) {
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

	// The directory listing answers "does this organisation own that handle" with one indexed read.
	// `open` would also wake the agent's home for its profile and trail, which this check never uses.
	const agents = await createAgents(env).list(organizationId);
	if (!agents.some((agent) => agent.handle === handle)) return refused;

	return { ok: true, viewer: { organizationId, actor: `agent:${handle}` } };
}
