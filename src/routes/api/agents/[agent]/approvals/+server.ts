import { openOwned, ownerOf, respond } from '$lib/composition/agents-api';
import { pageOf, readQuery } from '$lib/composition/json-api';
import { approvalStatuses, type ApprovalStatus } from '$lib/modules/agents/client';
import { createValidator } from '$lib/shared/validation';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// The actions that wait for an admin (agents stage 6), newest first. Any member of the owning
// organisation may read them; only an admin may resolve one (`./[approvalId]`).

const approvalsQuery = createValidator<{ status?: string; cursor?: string; limit?: string }>({
	type: 'object',
	properties: {
		status: { type: 'string', enum: [...approvalStatuses] },
		cursor: { type: 'string', maxLength: 1024 },
		limit: { type: 'string', pattern: '^[0-9]{1,6}$' }
	},
	additionalProperties: false,
	errorMessage:
		'`status` is pending, granted, or revoked; `cursor` a previous `next`; `limit` a whole number.'
});

export const GET: RequestHandler = ({ params, url, locals, platform }) =>
	respond(async () => {
		const home = openOwned(ownerOf(platform, locals), params.agent);
		const query = readQuery(url, approvalsQuery);
		const { cursor, limit } = pageOf(query);
		return json(await home.approvals((query.status as ApprovalStatus) ?? null, cursor, limit));
	});
