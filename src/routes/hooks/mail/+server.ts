import { organisationOwners } from '$lib/composition/agent-owners';
import { apiError, envOf } from '$lib/composition/json-api';
import { arrivalPoint, metersFor } from '$lib/composition/meters';
import { createAgents } from '$lib/modules/agents/server';
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// Mail to an issued address at `<AGENT_EMAIL_DOMAIN>`. Not a public endpoint: the Worker's `email` handler
// (worker.js) hands each message to the app through this route, with a token it makes up for that
// one call and passes in the call's own `env`. No request from outside ever carries that env, so
// from outside this route does not exist (404).
//
// The body is the raw RFC 5322 message, unparsed; the envelope travels in headers. 202 means stored
// (or already stored). 4xx carries the reason the Worker rejects the mail with at SMTP time, so the
// sender gets a bounce. 5xx makes the Worker throw, and Email Routing tries again later.
//
// Owner mail is stored `delivered` and starts a turn from the agent's home, as chat does (agents
// stage 7). A copy of a stored message through another of the agent's addresses adds its path and
// nothing else, and never upgrades the item's trust; each writes a `security` point, with no
// address, subject, or body in it.

export const POST: RequestHandler = async ({ request, platform }) => {
	const env = envOf(platform);
	const token = env.AGENT_MAIL_TOKEN;
	if (!token || request.headers.get('x-agent-mail-token') !== token) error(404, 'Not found');

	const raw = new Uint8Array(await request.arrayBuffer());
	const result = await createAgents(env, { owners: organisationOwners(env) }).receiveEmail({
		to: request.headers.get('x-envelope-to') ?? '',
		from: request.headers.get('x-envelope-from') ?? '',
		raw
	});
	const meters = metersFor(env);
	if (!result.ok) {
		// Admitted, then refused by `arrive`'s own re-check: the address changed in between.
		if (result.rechecked && result.agentId) {
			meters.security(arrivalPoint(result.agentId, 'email', 'arrival_refused', 'address_refused'));
		}
		return apiError(result.reason === 'too_large' ? 413 : 422, result.reason, result.message);
	}
	const { agentId, secondPath, trustNotUpgraded } = result.value;
	if (secondPath) meters.security(arrivalPoint(agentId, 'email', 'second_path'));
	if (trustNotUpgraded) meters.security(arrivalPoint(agentId, 'email', 'trust_not_upgraded'));
	return json(
		{ id: result.value.item.id, duplicate: result.value.duplicate, trust: result.value.item.trust },
		{ status: 202 }
	);
};
