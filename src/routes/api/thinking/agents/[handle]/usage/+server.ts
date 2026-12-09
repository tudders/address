import { agentScope, memberOf, respond, usageView } from '$lib/composition/thinking-api';
import { readQuery } from '$lib/composition/json-api';
import { createValidator } from '$lib/shared/validation';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// What one agent's thinking cost: today and the last `days` days (1–31, default 7), by day and
// model, against its daily budget, with its latest calls. Read from the agent's own ledger.

const usageQuery = createValidator<{ days?: string }>({
	type: 'object',
	properties: { days: { type: 'string', pattern: '^[0-9]{1,2}$' } },
	additionalProperties: false,
	errorMessage: '`days` is a whole number from 1 to 31.'
});

export const GET: RequestHandler = ({ url, locals, params, platform }) =>
	respond(async () => {
		const member = memberOf(platform, locals);
		const { days } = readQuery(url, usageQuery);
		const scope = await agentScope(member, params.handle);
		const view = await member.thinking.viewUsage(scope, days ? Number(days) : undefined);
		return json(usageView(view));
	});
