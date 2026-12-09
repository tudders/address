import { openOwned, ownerOf, respond } from '$lib/composition/agents-api';
import { readQuery } from '$lib/composition/json-api';
import { inboxRules } from '$lib/modules/agents/client';
import { createValidator } from '$lib/shared/validation';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// The agent's unified inbox (docs/neon/expo-client.md, "Inbox"): every channel, newest first,
// filtered and searched. Read from the agent's home; nothing here wakes a model.

type InboxQuery = {
	q?: string;
	channel?: string;
	author?: string;
	locale?: string;
	before?: string;
	limit?: string;
};

// Shape only, with room to spare; the inbox's own rules refuse a malformed filter in its own words.
const inboxQuery = createValidator<InboxQuery>({
	type: 'object',
	properties: {
		q: { type: 'string', maxLength: inboxRules.queryMax * 2 },
		channel: { type: 'string', maxLength: 64 },
		author: { type: 'string', maxLength: 400 },
		locale: { type: 'string', maxLength: 1024 },
		before: { type: 'string', maxLength: 1024 },
		limit: { type: 'string', pattern: '^[0-9]{1,6}$' }
	},
	additionalProperties: false,
	errorMessage:
		'The inbox takes q, channel, author, locale, before (a previous `next`), and limit (a whole number). Nothing else.'
});

export const GET: RequestHandler = ({ params, url, locals, platform }) =>
	respond(async () => {
		const home = await openOwned(ownerOf(platform, locals), params.handle);
		const { limit, ...filters } = readQuery(url, inboxQuery);
		return json(await home.inbox({ ...filters, limit: limit ? Number(limit) : undefined }));
	});
