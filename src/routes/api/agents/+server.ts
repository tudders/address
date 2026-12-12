import {
	requireAgentPermission,
	addressView,
	listingView,
	ownerOf,
	respond,
	unwrap
} from '$lib/composition/agents-api';
import {
	envOf,
	pageOf,
	pageQuerySchema,
	readBody,
	readQuery,
	type PageQuery
} from '$lib/composition/json-api';
import { agentRules, messageRules } from '$lib/modules/agents/client';
import { agentEmailDomain } from '$lib/modules/agents/server';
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

// Shape only, at twice the domain's limits: the use case refuses an over-long name in the product's
// own words. There is no handle: an agent's identity is an id made at birth (ADR 0007). `clientId`
// (stage 6) makes a retried birth find the agent the first attempt made.
const birthBody = createValidator<{ name: string; purpose: string; clientId?: string }>({
	type: 'object',
	properties: {
		name: { type: 'string', maxLength: agentRules.nameMax * 2 },
		purpose: { type: 'string', maxLength: agentRules.purposeMax * 2 },
		clientId: { type: 'string', maxLength: messageRules.clientIdMax * 2 }
	},
	required: ['name', 'purpose'],
	// Anything else is refused, never ignored: owner and actor come from the session only.
	additionalProperties: false,
	errorMessage:
		'An agent is born with a name and a purpose, and optionally a clientId — strings, nothing else.'
});

export const POST: RequestHandler = ({ request, locals, platform }) =>
	respond(async () => {
		const owner = ownerOf(platform, locals);
		await requireAgentPermission(locals, 'create');
		const body = await readBody(request, birthBody);
		const born = unwrap(
			await owner.agents.birth({
				...body,
				organizationId: owner.organizationId,
				userId: owner.userId
			})
		);
		return json(
			{
				agent: listingView(born.listing),
				ownerAddress: addressView(born.ownerAddress, agentEmailDomain(envOf(platform))),
				receipt: born.receipt
			},
			{ status: 201 }
		);
	});
