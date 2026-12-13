import { adminOnly, mayChangeAgents } from '$lib/composition/agents-api';
import { createAgents } from '$lib/modules/agents/server';
import { agentRules } from '$lib/modules/agents/client';
import { createValidator, formDataToObject } from '$lib/shared/validation';
import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';

// A protocol adapter: read the form, name the use case, turn the result into a message. The
// organisation comes from the session, never the request (docs/architecture/database.md, rule 21).
function organisationOf(locals: App.Locals): string {
	const organizationId = locals.session?.activeOrganizationId;
	if (!organizationId) error(500, 'No active organisation for this session.');
	return organizationId;
}

export const load: PageServerLoad = async ({ locals, parent, platform }) => {
	if (!locals.user) redirect(303, '/login');
	if (!platform) error(503, 'Platform bindings are unavailable.');
	// A removed member's session has no organisation (agents stage 8). The layout gives it one, so
	// only that session waits for it; a session that carries its organisation never waits.
	const organizationId = locals.session?.activeOrganizationId ?? (await parent()).organizationId;
	if (!organizationId) error(500, 'No active organisation for this session.');

	// Unawaited: the list is a section and streams behind its own skeleton (ADR 0003). It is the
	// newest page. The full list is paged through `/api/agents`.
	return {
		// Birthing spends the organisation's cap, so only an admin is offered it (agents stage 5).
		canBirth: await mayChangeAgents(locals, 'create'),
		agents: createAgents(platform.env)
			.list(organizationId)
			.then((page) => page.items)
	};
};

// Shape only. The name and purpose rules belong to the domain and are applied by the use case. There
// is no handle: an agent's identity is an id made at birth (ADR 0007).
const birthForm = createValidator<{ name: string; purpose: string }>({
	type: 'object',
	properties: {
		name: { type: 'string', maxLength: agentRules.nameMax * 2 },
		purpose: { type: 'string', maxLength: agentRules.purposeMax * 2 }
	},
	required: ['name', 'purpose'],
	// Anything else is refused, never ignored: the organisation and user come from the session only.
	additionalProperties: false,
	errorMessage: 'An agent needs a name and a purpose.'
});

export const actions: Actions = {
	async birth({ request, locals, platform }) {
		const user = locals.user;
		if (!user) redirect(303, '/login');
		if (!platform)
			return fail(503, { message: 'Platform bindings are unavailable.', failed: true });

		const parsed = birthForm.parse(formDataToObject(await request.formData()));
		if (!parsed.ok) return fail(400, { message: parsed.message, failed: true });
		if (!(await mayChangeAgents(locals, 'create'))) {
			return fail(403, { message: adminOnly, failed: true });
		}

		const { name, purpose } = parsed.value;
		// Named fields only, trusted values last: nothing the form sends can name the owner.
		const result = await createAgents(platform.env).birth({
			name,
			purpose,
			organizationId: organisationOf(locals),
			userId: user.id
		});
		if (!result.ok) {
			const status = result.error.code === 'home_unavailable' ? 503 : 400;
			return fail(status, { message: result.error.message, failed: true });
		}

		return {
			message: `${result.value.listing.name} was born.`,
			agentId: result.value.listing.agentId
		};
	}
};
