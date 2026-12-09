import { resolve } from '$app/paths';
import { agentEmailDomain, createAgents, statusOf } from '$lib/modules/agents/server';
import { messageRules } from '$lib/modules/agents/client';
import { createValidator, formDataToObject } from '$lib/shared/validation';
import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params, platform, url }) => {
	if (!locals.user) redirect(303, '/login');
	if (!platform) error(503, 'Platform bindings are unavailable.');
	const organizationId = locals.session?.activeOrganizationId;
	if (!organizationId) error(500, 'No active organisation for this session.');

	// Another organisation's agent and a missing one get the same answer.
	const home = await createAgents(platform.env).open(organizationId, params.handle);
	if (!home) error(404, 'Agent not found.');

	// Unawaited: profile, chat, inbox, addresses, and trail are sections and each streams on its own
	// (ADR 0003). The trail is the newest page; older receipts are paged through the API. The chat
	// starts from the first page of the conversation and catches up through the API; the inbox starts
	// from its newest page and searches through the API. The webhook secret is never in the page.
	const emailDomain = agentEmailDomain(platform.env);
	return {
		listing: home.listing,
		profile: home.profile(),
		messages: home.messages(),
		inbox: home.inbox({ limit: 25 }),
		hook: home.hookSecret().then((hook) => (hook ? { createdAt: hook.createdAt } : null)),
		hookUrl: new URL(resolve('/hooks/agents/[handle]', { handle: home.listing.handle }), url.origin)
			.href,
		emailAddress: emailDomain ? `${home.listing.handle}@${emailDomain}` : null,
		trail: home.trail().then((page) => page.items)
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

export const actions: Actions = {
	async send({ request, locals, params, platform }) {
		if (!locals.user) redirect(303, '/login');
		if (!platform) return fail(503, { message: 'Platform bindings are unavailable.' });
		const organizationId = locals.session?.activeOrganizationId;
		if (!organizationId) return fail(403, { message: 'Choose an organisation first.' });

		const parsed = sendForm.parse(formDataToObject(await request.formData()));
		if (!parsed.ok) return fail(400, { message: parsed.message });

		const sent = await createAgents(platform.env).send({
			...parsed.value,
			handle: params.handle,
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

		const rotated = await createAgents(platform.env).rotateHook({
			handle: params.handle,
			organizationId,
			userId: locals.user.id
		});
		if (!rotated.ok) return fail(statusOf(rotated.error), { message: rotated.error.message });
		return { hook: rotated.value.hook };
	}
};
