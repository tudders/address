import {
	adminOnly,
	agentsFor,
	hookView,
	mayChangeAgents,
	meterDecision
} from '$lib/composition/agents-api';
import {
	AgentNotFoundError,
	agentEmailDomain,
	createAgents,
	statusOf
} from '$lib/modules/agents/server';
import { hookRules, mailAddressRules, messageRules } from '$lib/modules/agents/client';
import { thinkingFor } from '$lib/composition/thinking';
import { scopeOf } from '$lib/composition/thinking-api';
import { createValidator, formDataToObject } from '$lib/shared/validation';
import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params, parent, platform, url }) => {
	if (!locals.user) redirect(303, '/login');
	if (!platform) error(503, 'Platform bindings are unavailable.');
	// A session can arrive here with no active organisation: a member an admin removed has theirs
	// cleared (agents stage 8), often with this very page open. The layout above gives every
	// session one, so only such a session waits for it, and then asks as that organisation, where
	// this agent is not found. A session that carries its organisation never waits.
	const organizationId = locals.session?.activeOrganizationId ?? (await parent()).organizationId;
	if (!organizationId) error(500, 'No active organisation for this session.');

	// One call to the agent's home answers every section's first read (agents stage 8; stage 7 made
	// seven). It is also the ownership check: the home refuses another organisation, with no directory
	// read, and another organisation's agent and a missing one get the same answer.
	const home = createAgents(platform.env).open(organizationId, params.agent);
	if (!home) error(404, 'Agent not found.');
	let opening;
	try {
		opening = await home.opening();
	} catch (cause) {
		if (cause instanceof AgentNotFoundError) error(404, 'Agent not found.');
		throw cause;
	}

	// Each section still gets its own promise, already resolved, so every section component and its
	// `{#await}` block is as it was (ADR 0003, "Sections that read one single-threaded object"). The
	// chat is the latest messages and the feed's head: it continues on the live socket, and never
	// reads the conversation from its first message. The inbox, addresses, hooks, and trail page on
	// through their own API routes. The answer is the same for every member and holds no secret: an
	// issued hook's is shown once, in the answer that issued it, and the legacy one is read on demand
	// by an admin. Any member may talk to the agent and read it, its addresses, and its hooks;
	// changing them is an admin's (agents stages 5 and 7), which `canManage` decides in memory.
	const { profile } = opening;
	const emailDomain = agentEmailDomain(platform.env);
	const canManage = await mayChangeAgents(locals, 'manage');
	return {
		agent: { agentId: profile.agentId, address: profile.address, name: profile.name },
		canManage,
		profile: Promise.resolve(profile),
		messages: Promise.resolve(opening.chat),
		inbox: Promise.resolve(opening.inbox),
		hooks: Promise.resolve(
			opening.hooks.items.map((hook) => hookView(hook, url.origin, home.agentId))
		),
		emailDomain,
		addresses: Promise.resolve(opening.addresses.items),
		trail: Promise.resolve(opening.trail.items),
		approvals: Promise.resolve(opening.approvals.items),
		// Whether the agent can think: a section of its own, from its thinking ledger and the
		// organisation's model keys, streamed so the page never waits on it (ADR 0003). Unreadable is
		// null, and the page says nothing rather than something wrong.
		modelKey: modelKeyOf(platform.env, organizationId, profile.agentId)
	};
};

/** Whether the agent has a model key, and whether the organisation has any to choose from. */
async function modelKeyOf(
	env: Env,
	organizationId: string,
	agentId: string
): Promise<{ readonly chosen: boolean; readonly connected: boolean } | null> {
	try {
		const scope = await scopeOf(env, organizationId, agentId);
		if (!scope) return null;
		return await thinkingFor(env).keyStatus(scope);
	} catch {
		return null;
	}
}

// Shape only; the message rules belong to the domain and are applied by the use case.
const sendForm = createValidator<{ body: string; clientId: string }>({
	type: 'object',
	properties: {
		body: { type: 'string', maxLength: messageRules.bodyMax * 2 },
		clientId: { type: 'string', maxLength: messageRules.clientIdMax * 2 }
	},
	required: ['body', 'clientId'],
	additionalProperties: false,
	errorMessage: 'A message needs some words.'
});

// Shape only; who an address is for and on what terms are checked by the domain.
const issueForm = createValidator<{
	givenTo: string;
	accept?: string;
	sender?: string;
	until?: string;
	label?: string;
}>({
	type: 'object',
	properties: {
		givenTo: { type: 'string', maxLength: mailAddressRules.givenToMax * 2 },
		accept: { type: 'string', maxLength: 16 },
		sender: { type: 'string', maxLength: 320 },
		until: { type: 'string', maxLength: 40 },
		label: { type: 'string', maxLength: mailAddressRules.labelMax * 2 }
	},
	required: ['givenTo'],
	additionalProperties: false,
	errorMessage: 'Say who the address is for.'
});

const decideForm = createValidator<{ approvalId: string; decision: 'grant' | 'revoke' }>({
	type: 'object',
	properties: {
		approvalId: { type: 'string', maxLength: 64 },
		decision: { type: 'string', enum: ['grant', 'revoke'] }
	},
	required: ['approvalId', 'decision'],
	additionalProperties: false,
	errorMessage: 'Grant or revoke one approval.'
});

// Shape only; trust, scope, and the cap are checked by the domain. `tools` arrives as one value per
// ticked box and is joined before this; `places` is typed as labels, comma separated.
const issueHookForm = createValidator<{
	givenTo: string;
	label?: string;
	trust?: string;
	tools?: string;
	places?: string;
	dailyTurns?: string;
}>({
	type: 'object',
	properties: {
		givenTo: { type: 'string', maxLength: hookRules.givenToMax * 2 },
		label: { type: 'string', maxLength: hookRules.labelMax * 2 },
		trust: { type: 'string', enum: ['content', 'instruction'] },
		tools: { type: 'string', maxLength: 64 },
		places: { type: 'string', maxLength: 2000 },
		dailyTurns: { type: 'string', pattern: '^[0-9]{1,4}$' }
	},
	required: ['givenTo'],
	additionalProperties: false,
	errorMessage: 'Say who the webhook is for.'
});

const revokeHookForm = createValidator<{ hookId: string }>({
	type: 'object',
	properties: { hookId: { type: 'string', maxLength: 64 } },
	required: ['hookId'],
	additionalProperties: false,
	errorMessage: 'Name the webhook to revoke.'
});

/** A form's fields, with each empty one left out and each repeated one joined by commas. */
function formFields(form: FormData): Record<string, string> {
	const fields: Record<string, string> = {};
	for (const key of new Set(form.keys())) {
		const values = form
			.getAll(key)
			.filter((value): value is string => typeof value === 'string' && value.trim() !== '');
		if (values.length) fields[key] = values.join(',');
	}
	return fields;
}

const revokeForm = createValidator<{ addressId: string }>({
	type: 'object',
	properties: { addressId: { type: 'string', maxLength: 64 } },
	required: ['addressId'],
	additionalProperties: false,
	errorMessage: 'Name the address to revoke.'
});

export const actions: Actions = {
	/** An admin grants or revokes an action that waits (stage 6). The same as the JSON API. */
	async decideApproval({ request, locals, params, platform }) {
		if (!locals.user) redirect(303, '/login');
		if (!platform) return fail(503, { message: 'Platform bindings are unavailable.' });
		const organizationId = locals.session?.activeOrganizationId;
		if (!organizationId) return fail(403, { message: 'Choose an organisation first.' });
		if (!(await mayChangeAgents(locals, 'manage'))) return fail(403, { message: adminOnly });

		const parsed = decideForm.parse(formDataToObject(await request.formData()));
		if (!parsed.ok) return fail(400, { message: parsed.message });

		const decided = await createAgents(platform.env).decideApproval({
			...parsed.value,
			agentId: params.agent,
			organizationId,
			userId: locals.user.id
		});
		if (!decided.ok) return fail(statusOf(decided.error), { message: decided.error.message });
		meterDecision(platform.env, params.agent, decided.value);
		return {
			decided: { approvalId: decided.value.approval.id, status: decided.value.approval.status }
		};
	},

	async send({ request, locals, params, platform }) {
		if (!locals.user) redirect(303, '/login');
		if (!platform) return fail(503, { message: 'Platform bindings are unavailable.' });
		const organizationId = locals.session?.activeOrganizationId;
		if (!organizationId) return fail(403, { message: 'Choose an organisation first.' });

		const parsed = sendForm.parse(formDataToObject(await request.formData()));
		if (!parsed.ok) return fail(400, { message: parsed.message });

		const sent = await createAgents(platform.env).send({
			...parsed.value,
			agentId: params.agent,
			organizationId,
			userId: locals.user.id
		});
		if (!sent.ok) return fail(statusOf(sent.error), { message: sent.error.message });

		// Returned, not redirected: the chat section adds it in place and the live socket (or the poll,
		// without one) brings the reply, so the page's other sections are not reloaded for every
		// message.
		return { sent: sent.value.message };
	},

	/**
	 * Gives a webhook to one outside system (agents stage 7). Its secret is in this answer and in no
	 * other: the section shows it once.
	 */
	async issueHook({ request, locals, params, platform, url }) {
		if (!locals.user) redirect(303, '/login');
		if (!platform) return fail(503, { message: 'Platform bindings are unavailable.' });
		const organizationId = locals.session?.activeOrganizationId;
		if (!organizationId) return fail(403, { message: 'Choose an organisation first.' });
		if (!(await mayChangeAgents(locals, 'manage'))) return fail(403, { message: adminOnly });

		const parsed = issueHookForm.parse(formFields(await request.formData()));
		if (!parsed.ok) return fail(400, { message: parsed.message });

		const issued = await agentsFor(platform.env).issueHook({
			...parsed.value,
			agentId: params.agent,
			organizationId,
			userId: locals.user.id
		});
		if (!issued.ok) return fail(statusOf(issued.error), { message: issued.error.message });
		return {
			issuedHook: hookView(issued.value.hook, url.origin, params.agent),
			secret: issued.value.secret
		};
	},

	/** Takes one webhook back. Its deliveries are refused from this moment; the others still work. */
	async revokeHook({ request, locals, params, platform, url }) {
		if (!locals.user) redirect(303, '/login');
		if (!platform) return fail(503, { message: 'Platform bindings are unavailable.' });
		const organizationId = locals.session?.activeOrganizationId;
		if (!organizationId) return fail(403, { message: 'Choose an organisation first.' });
		if (!(await mayChangeAgents(locals, 'manage'))) return fail(403, { message: adminOnly });

		const parsed = revokeHookForm.parse(formDataToObject(await request.formData()));
		if (!parsed.ok) return fail(400, { message: parsed.message });

		const revoked = await createAgents(platform.env).revokeHook({
			hookId: parsed.value.hookId,
			agentId: params.agent,
			organizationId,
			userId: locals.user.id
		});
		if (!revoked.ok) return fail(statusOf(revoked.error), { message: revoked.error.message });
		return { revokedHook: hookView(revoked.value.hook, url.origin, params.agent) };
	},

	/** Gives out a new mail address for the agent (ADR 0007). The domain rules apply in the use case. */
	async issueAddress({ request, locals, params, platform }) {
		if (!locals.user) redirect(303, '/login');
		if (!platform) return fail(503, { message: 'Platform bindings are unavailable.' });
		const organizationId = locals.session?.activeOrganizationId;
		if (!organizationId) return fail(403, { message: 'Choose an organisation first.' });
		if (!(await mayChangeAgents(locals, 'manage'))) return fail(403, { message: adminOnly });

		const parsed = issueForm.parse(formDataToObject(await request.formData()));
		if (!parsed.ok) return fail(400, { message: parsed.message });

		const issued = await createAgents(platform.env).issueAddress({
			...parsed.value,
			agentId: params.agent,
			organizationId,
			userId: locals.user.id
		});
		if (!issued.ok) return fail(statusOf(issued.error), { message: issued.error.message });
		return { issued: issued.value.address };
	},

	/** Takes an address back. Mail to it is turned away from this moment. */
	async revokeAddress({ request, locals, params, platform }) {
		if (!locals.user) redirect(303, '/login');
		if (!platform) return fail(503, { message: 'Platform bindings are unavailable.' });
		const organizationId = locals.session?.activeOrganizationId;
		if (!organizationId) return fail(403, { message: 'Choose an organisation first.' });
		if (!(await mayChangeAgents(locals, 'manage'))) return fail(403, { message: adminOnly });

		const parsed = revokeForm.parse(formDataToObject(await request.formData()));
		if (!parsed.ok) return fail(400, { message: parsed.message });

		const revoked = await createAgents(platform.env).revokeAddress({
			addressId: parsed.value.addressId,
			agentId: params.agent,
			organizationId,
			userId: locals.user.id
		});
		if (!revoked.ok) return fail(statusOf(revoked.error), { message: revoked.error.message });
		return { revoked: revoked.value.address };
	}
};
