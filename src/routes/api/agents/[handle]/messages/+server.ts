import { openOwned, ownerOf, respond, unwrap } from '$lib/composition/agents-api';
import { readBody, readQuery } from '$lib/composition/json-api';
import { messageRules } from '$lib/modules/agents/client';
import { createValidator } from '$lib/shared/validation';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// The owner's conversation with one agent (docs/neon/expo-client.md, "Chat"). Sending stores the
// message in the agent's home and answers 202 at once: delivery never waits for the reply. The reply
// and every status change are read back through the change feed below.

const feedQuery = createValidator<{ after?: string; limit?: string }>({
	type: 'object',
	properties: {
		after: { type: 'string', maxLength: 1024 },
		limit: { type: 'string', pattern: '^[0-9]{1,6}$' }
	},
	// `?cursor=` is refused rather than ignored: here the position is `after`, and ignoring it would
	// silently replay the whole conversation.
	additionalProperties: false,
	errorMessage:
		'`after` is the `cursor` of the last message you have (or a `next`), and `limit` a whole number. Nothing else.'
});

export const GET: RequestHandler = ({ params, url, locals, platform }) =>
	respond(async () => {
		const home = await openOwned(ownerOf(platform, locals), params.handle);
		const { after, limit } = readQuery(url, feedQuery);
		return json(await home.messages(after || null, limit ? Number(limit) : undefined));
	});

// Shape only, at twice the domain's limits: the use case refuses an empty or over-long message in the
// product's own words.
const sendBody = createValidator<{ body: string; clientId: string }>({
	type: 'object',
	properties: {
		body: { type: 'string', maxLength: messageRules.bodyMax * 2 },
		clientId: { type: 'string', maxLength: messageRules.clientIdMax * 2 }
	},
	required: ['body', 'clientId'],
	// Anything else is refused, never ignored: the author comes from the session only.
	additionalProperties: false,
	errorMessage: 'A message is a body and a clientId — strings, nothing else.'
});

export const POST: RequestHandler = ({ params, request, locals, platform }) =>
	respond(async () => {
		const owner = ownerOf(platform, locals);
		const body = await readBody(request, sendBody);
		const sent = unwrap(
			await owner.agents.send({
				...body,
				handle: params.handle,
				organizationId: owner.organizationId,
				userId: owner.userId
			})
		);
		return json(sent, { status: 202 });
	});
