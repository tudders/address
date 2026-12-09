import { organisationOwners } from '$lib/composition/agent-owners';
import { apiError, envOf } from '$lib/composition/json-api';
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

export const POST: RequestHandler = async ({ request, platform }) => {
	const env = envOf(platform);
	const token = env.AGENT_MAIL_TOKEN;
	if (!token || request.headers.get('x-agent-mail-token') !== token) error(404, 'Not found');

	const raw = new Uint8Array(await request.arrayBuffer());
	const result = await createAgents(env, { owners: organisationOwners(env.DB) }).receiveEmail({
		to: request.headers.get('x-envelope-to') ?? '',
		from: request.headers.get('x-envelope-from') ?? '',
		raw
	});
	if (!result.ok) {
		return apiError(result.reason === 'too_large' ? 413 : 422, result.reason, result.message);
	}
	return json(
		{ id: result.value.item.id, duplicate: result.value.duplicate, trust: result.value.item.trust },
		{ status: 202 }
	);
};
