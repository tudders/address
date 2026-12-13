import { resolveActor } from '$lib/composition/actor';
import { createAgents } from '$lib/modules/agents/server';
import { placeRules } from '$lib/modules/places/client';
import { createPlaces, statusOf } from '$lib/modules/places/server';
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
	const places = createPlaces(platform.env);

	// Unawaited: each list is a section and streams behind its own skeleton (ADR 0003).
	return {
		orgPlaces: places.listForOrganisation(organizationId),
		publicPlaces: places.listPublic(null, placeRules.pageDefault).then((page) => page.items),
		agents: createAgents(platform.env)
			.list(organizationId)
			.then((page) => page.items.map(({ agentId, name }) => ({ agentId, name })))
	};
};

// Shape only. Label, title, and visibility rules belong to the domain and are applied by the use
// case, which is what turns a malformed label into a message in the product's own words.
const createForm = createValidator<{
	slug?: string;
	title: string;
	description?: string;
	visibility?: string;
	as?: string;
}>({
	type: 'object',
	properties: {
		slug: { type: 'string', maxLength: placeRules.slugMax * 2 },
		title: { type: 'string', maxLength: placeRules.titleMax * 2 },
		description: { type: 'string', maxLength: placeRules.descriptionMax * 2 },
		visibility: { type: 'string', maxLength: 32 },
		as: { type: 'string', maxLength: 64 }
	},
	required: ['title'],
	// Anything else is refused, never ignored: owner and actor come from the session only.
	additionalProperties: false,
	errorMessage: 'A place needs a title.'
});

export const actions: Actions = {
	async create({ request, locals, platform }) {
		if (!locals.user) redirect(303, '/login');
		if (!platform)
			return fail(503, { message: 'Platform bindings are unavailable.', failed: true });

		const parsed = createForm.parse(formDataToObject(await request.formData()));
		if (!parsed.ok) return fail(400, { message: parsed.message, failed: true });
		const { as, slug, title, description, visibility } = parsed.value;

		const actor = await resolveActor(platform.env, locals, as);
		if (!actor.ok) return fail(actor.status, { message: actor.message, failed: true });
		if (!actor.viewer.actor)
			return fail(401, { message: 'Sign in to create a place.', failed: true });

		// Named fields only, trusted values last: nothing the form sends can name the owner or actor.
		const result = await createPlaces(platform.env).create({
			slug,
			title,
			description,
			visibility,
			organizationId: organisationOf(locals),
			actor: actor.viewer.actor
		});
		if (!result.ok)
			return fail(statusOf(result.error), { message: result.error.message, failed: true });

		redirect(303, `/app/places/${result.value.listing.placeId}`);
	}
};
