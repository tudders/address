import { memberOf, overviewView, respond } from '$lib/composition/thinking-api';
import { readQuery } from '$lib/composition/json-api';
import { createValidator } from '$lib/shared/validation';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// What the organisation's thinking cost across every agent: today and the last `days` days (1–31,
// default 7), by day, model, and agent, against the agents' budgets added up. One read of the
// organisation's rollup, which each agent's ledger reports to; it can lag by a few seconds. Each
// agent's own ledger (`/api/thinking/agents/<handle>/usage`) is the exact figure.

const usageQuery = createValidator<{ days?: string }>({
	type: 'object',
	properties: { days: { type: 'string', pattern: '^[0-9]{1,2}$' } },
	additionalProperties: false,
	errorMessage: '`days` is a whole number from 1 to 31.'
});

export const GET: RequestHandler = ({ url, locals, platform }) =>
	respond(async () => {
		const member = memberOf(platform, locals);
		const { days } = readQuery(url, usageQuery);
		const view = await member.thinking.viewOverview(
			member.organizationId,
			days ? Number(days) : undefined
		);
		return json(overviewView(view));
	});
