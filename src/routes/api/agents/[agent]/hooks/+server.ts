import {
	hookView,
	openOwned,
	ownerOf,
	requireAgentPermission,
	respond,
	unwrap
} from '$lib/composition/agents-api';
import {
	pageOf,
	pageQuerySchema,
	readBody,
	readQuery,
	type PageQuery
} from '$lib/composition/json-api';
import { hookRules } from '$lib/modules/agents/client';
import { createValidator } from '$lib/shared/validation';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// The webhooks an agent has given out (agents stage 7): to whom, with what trust and scope, how many
// turns each started today, and whether each has been taken back. Any member may read them; no item
// ever carries a secret. Posting issues a new one (an admin), with a `grant` receipt naming them; the
// answer is the only one that ever carries the hook's secret.

const pageQuery = createValidator<PageQuery>(pageQuerySchema);

export const GET: RequestHandler = ({ params, url, locals, platform }) =>
	respond(async () => {
		const home = openOwned(ownerOf(platform, locals), params.agent);
		const { cursor, limit } = pageOf(readQuery(url, pageQuery));
		const page = await home.hooks(cursor, limit);
		return json({
			items: page.items.map((hook) => hookView(hook, url.origin, home.agentId)),
			next: page.next
		});
	});

// Shape only, at twice the domain's limits; the use case reads the terms in the product's words.
const issueBody = createValidator<{
	givenTo: string;
	label?: string;
	trust?: string;
	tools?: string[];
	places?: string[];
	dailyTurns?: number;
}>({
	type: 'object',
	properties: {
		givenTo: { type: 'string', maxLength: hookRules.givenToMax * 2 },
		label: { type: 'string', maxLength: hookRules.labelMax * 2 },
		trust: { type: 'string', maxLength: 16 },
		tools: { type: 'array', maxItems: 4, items: { type: 'string', maxLength: 32 } },
		places: {
			type: 'array',
			maxItems: hookRules.placesMax * 2,
			items: { type: 'string', maxLength: 200 }
		},
		dailyTurns: { type: 'integer' }
	},
	required: ['givenTo'],
	additionalProperties: false,
	errorMessage:
		'A webhook takes givenTo, and optionally label, trust ("content" or "instruction"), tools, places, and dailyTurns.'
});

export const POST: RequestHandler = ({ params, request, url, locals, platform }) =>
	respond(async () => {
		const owner = ownerOf(platform, locals);
		await requireAgentPermission(locals, 'manage');
		const body = await readBody(request, issueBody);
		const issued = unwrap(
			await owner.agents.issueHook({
				...body,
				agentId: params.agent,
				organizationId: owner.organizationId,
				userId: owner.userId
			})
		);
		return json(
			{
				hook: hookView(issued.hook, url.origin, params.agent),
				secret: issued.secret,
				receipt: issued.receipt
			},
			{ status: 201 }
		);
	});
