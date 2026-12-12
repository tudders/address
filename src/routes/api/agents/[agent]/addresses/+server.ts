import {
	requireAgentPermission,
	addressView,
	openOwned,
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
import { mailAddressRules } from '$lib/modules/agents/client';
import { agentEmailDomain } from '$lib/modules/agents/server';
import { createValidator } from '$lib/shared/validation';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// The mail addresses an agent has given out (ADR 0007): to whom, on what terms, and whether each has
// been taken back. Newest first, keyset-paged. Posting gives out a new one; the agent decides when,
// and until it acts for itself its owner does it here, with a `grant` receipt naming them.

const pageQuery = createValidator<PageQuery>(pageQuerySchema);

export const GET: RequestHandler = ({ params, url, locals, platform }) =>
	respond(async () => {
		const home = openOwned(ownerOf(platform, locals), params.agent);
		const { cursor, limit } = pageOf(readQuery(url, pageQuery));
		const page = await home.addresses(cursor, limit);
		const domain = agentEmailDomain(envOf(platform));
		return json({
			items: page.items.map((address) => addressView(address, domain)),
			next: page.next
		});
	});

// Shape only, at twice the domain's limits; the use case reads the terms in the product's words.
const issueBody = createValidator<{
	givenTo: string;
	label?: string;
	accept?: string;
	sender?: string;
	until?: string;
}>({
	type: 'object',
	properties: {
		givenTo: { type: 'string', maxLength: mailAddressRules.givenToMax * 2 },
		label: { type: 'string', maxLength: mailAddressRules.labelMax * 2 },
		accept: { type: 'string', maxLength: 16 },
		sender: { type: 'string', maxLength: 320 },
		until: { type: 'string', maxLength: 40 }
	},
	required: ['givenTo'],
	additionalProperties: false,
	errorMessage:
		'An address takes givenTo, and optionally label, accept ("anyone" or "sender"), sender, and until — strings, nothing else.'
});

export const POST: RequestHandler = ({ params, request, locals, platform }) =>
	respond(async () => {
		const owner = ownerOf(platform, locals);
		await requireAgentPermission(locals, 'manage');
		const body = await readBody(request, issueBody);
		const issued = unwrap(
			await owner.agents.issueAddress({
				...body,
				agentId: params.agent,
				organizationId: owner.organizationId,
				userId: owner.userId
			})
		);
		return json(
			{
				address: addressView(issued.address, agentEmailDomain(envOf(platform))),
				receipt: issued.receipt
			},
			{ status: 201 }
		);
	});
