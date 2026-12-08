import { listingView, ownerOf, respond, unwrap } from '$lib/composition/agents-api';
import {
	pageOf,
	pageQuerySchema,
	readBody,
	readQuery,
	type PageQuery
} from '$lib/composition/json-api';
import { handleRules } from '$lib/modules/agents/client';
import { createValidator } from '$lib/shared/validation';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// The signed-in member's organisation's agents: the app's agent switcher, and where agents are born.

const pageQuery = createValidator<PageQuery>(pageQuerySchema);

export const GET: RequestHandler = ({ url, locals, platform }) =>
	respond(async () => {
		const owner = ownerOf(platform, locals);
		const { cursor, limit } = pageOf(readQuery(url, pageQuery));
		const page = await owner.agents.list(owner.organizationId, cursor, limit);
		return json({ items: page.items.map(listingView), next: page.next });
	});

// Shape only, at twice the domain's limits: the use case refuses a bad handle or an over-long name in
// the product's own words.
const birthBody = createValidator<{ handle: string; name: string; purpose: string }>({
	type: 'object',
	properties: {
		handle: { type: 'string', maxLength: handleRules.max * 2 },
		name: { type: 'string', maxLength: handleRules.nameMax * 2 },
		purpose: { type: 'string', maxLength: handleRules.purposeMax * 2 }
	},
	required: ['handle', 'name', 'purpose'],
	// Anything else is refused, never ignored: owner and actor come from the session only.
	additionalProperties: false,
	errorMessage: 'An agent is born with a handle, a name, and a purpose — strings, nothing else.'
});

export const POST: RequestHandler = ({ request, locals, platform }) =>
	respond(async () => {
		const owner = ownerOf(platform, locals);
		const body = await readBody(request, birthBody);
		const born = unwrap(
			await owner.agents.birth({
				...body,
				organizationId: owner.organizationId,
				userId: owner.userId
			})
		);
		return json({ agent: listingView(born.listing), receipt: born.receipt }, { status: 201 });
	});
