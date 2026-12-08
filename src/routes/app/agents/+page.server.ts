import { createAgents } from '$lib/modules/agents/server';
import { handleRules } from '$lib/modules/agents/client';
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

export const load: PageServerLoad = async ({ locals, platform }) => {
	if (!locals.user) redirect(303, '/login');
	if (!platform) error(503, 'Platform bindings are unavailable.');

	// Unawaited: the list is a section and streams behind its own skeleton (ADR 0003). It is the
	// newest page. The full list is paged through `/api/agents`.
	return {
		agents: createAgents(platform.env)
			.list(organisationOf(locals))
			.then((page) => page.items)
	};
};

// Shape only. The handle, name, and purpose rules belong to the domain and are applied by the use
// case, which is what turns a malformed handle into a message in the product's own words.
const birthForm = createValidator<{ handle: string; name: string; purpose: string }>({
	type: 'object',
	properties: {
		handle: { type: 'string', maxLength: handleRules.max * 2 },
		name: { type: 'string', maxLength: handleRules.nameMax * 2 },
		purpose: { type: 'string', maxLength: handleRules.purposeMax * 2 }
	},
	required: ['handle', 'name', 'purpose'],
	// Anything else is refused, never ignored: the organisation and user come from the session only.
	additionalProperties: false,
	errorMessage: 'An agent needs a handle, a name, and a purpose.'
});

export const actions: Actions = {
	async birth({ request, locals, platform }) {
		const user = locals.user;
		if (!user) redirect(303, '/login');
		if (!platform)
			return fail(503, { message: 'Platform bindings are unavailable.', failed: true });

		const parsed = birthForm.parse(formDataToObject(await request.formData()));
		if (!parsed.ok) return fail(400, { message: parsed.message, failed: true });

		const { handle, name, purpose } = parsed.value;
		// Named fields only, trusted values last: nothing the form sends can name the owner.
		const result = await createAgents(platform.env).birth({
			handle,
			name,
			purpose,
			organizationId: organisationOf(locals),
			userId: user.id
		});
		if (!result.ok) {
			const status = result.error.code === 'home_unavailable' ? 503 : 400;
			return fail(status, { message: result.error.message, failed: true });
		}

		return { message: `${result.value.listing.name} was born at ${result.value.listing.address}.` };
	}
};
