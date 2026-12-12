import { resolve } from '$app/paths';
import { adminOnly, mayChangeAgents, meterDecision } from '$lib/composition/agents-api';
import {
	AgentNotFoundError,
	agentEmailDomain,
	createAgents,
	statusOf
} from '$lib/modules/agents/server';
import { mailAddressRules, messageRules } from '$lib/modules/agents/client';
import { createValidator, formDataToObject } from '$lib/shared/validation';
import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params, platform, url }) => {
	if (!locals.user) redirect(303, '/login');
	if (!platform) error(503, 'Platform bindings are unavailable.');
	const organizationId = locals.session?.activeOrganizationId;
	if (!organizationId) error(500, 'No active organisation for this session.');

	// Another organisation's agent and a missing one get the same answer. The profile read is the
	// ownership check: the agent's home refuses another organisation, with no directory read.
	const home = createAgents(platform.env).open(organizationId, params.agent);
	if (!home) error(404, 'Agent not found.');
	let profile;
	try {
		profile = await home.profile();
	} catch (cause) {
		if (cause instanceof AgentNotFoundError) error(404, 'Agent not found.');
		throw cause;
	}

	// Unawaited: profile, chat, inbox, addresses, and trail are sections and each streams on its own
	// (ADR 0003). The trail is the newest page; older receipts are paged through the API. The chat
	// starts from the first page of the conversation and catches up through the API; the inbox starts
	// from its newest page and searches through the API. The webhook secret is never in the page.
	// Any member may talk to the agent and read it; its webhook and addresses are an admin's to
	// manage (agents stage 5), so a member's page neither offers those controls nor reads the hook.
	const emailDomain = agentEmailDomain(platform.env);
	const canManage = await mayChangeAgents(locals, 'manage');
	return {
		agent: { agentId: profile.agentId, address: profile.address, name: profile.name },
		canManage,
		profile: Promise.resolve(profile),
		messages: home.messages(),
		inbox: home.inbox({ limit: 25 }),
		hook: canManage
			? home.hookSecret().then((hook) => (hook ? { createdAt: hook.createdAt } : null))
			: Promise.resolve(null),
		hookUrl: new URL(resolve('/hooks/agents/[agent]', { agent: home.agentId }), url.origin).href,
		emailDomain,
		addresses: home.addresses().then((page) => page.items),
		trail: home.trail().then((page) => page.items),
		approvals: home.approvals('pending').then((page) => page.items)
	};
};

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

		// Returned, not redirected: the chat section adds it in place and polls for the reply, so the
		// page's other sections are not reloaded for every message.
		return { sent: sent.value.message };
	},

	/** A new webhook secret, shown once in the response; the old one stops working at once. */
	async rotateHook({ locals, params, platform }) {
		if (!locals.user) redirect(303, '/login');
		if (!platform) return fail(503, { message: 'Platform bindings are unavailable.' });
		const organizationId = locals.session?.activeOrganizationId;
		if (!organizationId) return fail(403, { message: 'Choose an organisation first.' });
		if (!(await mayChangeAgents(locals, 'manage'))) return fail(403, { message: adminOnly });

		const rotated = await createAgents(platform.env).rotateHook({
			agentId: params.agent,
			organizationId,
			userId: locals.user.id
		});
		if (!rotated.ok) return fail(statusOf(rotated.error), { message: rotated.error.message });
		return { hook: rotated.value.hook };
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
