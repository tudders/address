import { resolveActor } from '$lib/composition/actor';
import { createAgents } from '$lib/modules/agents/server';
import { placeRules } from '$lib/modules/places/client';
import { createPlaces, statusOf } from '$lib/modules/places/server';
import { createValidator, formDataToObject } from '$lib/shared/validation';
import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';

const pageQuery = createValidator<{ cursor?: string }>({
	type: 'object',
	properties: { cursor: { type: 'string', maxLength: 512 } },
	errorMessage: 'That page cursor is not valid.'
});

export const load: PageServerLoad = async ({ locals, params, platform, url }) => {
	if (!locals.user) redirect(303, '/login');
	if (!platform) error(503, 'Platform bindings are unavailable.');

	const query = pageQuery.parse(Object.fromEntries(url.searchParams));
	if (!query.ok) error(400, query.message);
	const cursor = query.value.cursor || null;

	const actor = await resolveActor(platform.env, locals, null);
	if (!actor.ok) error(actor.status, actor.message);

	// Opened once: the listing and access decision are shared by every section below (ADR 0003).
	// A place this viewer cannot read and a missing one get the same answer.
	const opened = await createPlaces(platform.env).open(actor.viewer, params.place);
	if (!opened.ok) error(statusOf(opened.error), opened.error.message);
	const place = opened.value;
	// An old label link still opens the place, at its permanent id URL. Temporary, because which
	// place a label names depends on the viewer's organisation.
	if (params.place !== place.listing.placeId) {
		redirect(302, `/app/places/${place.listing.placeId}${url.search}`);
	}

	const organizationId = locals.session?.activeOrganizationId;
	return {
		listing: place.listing,
		canPost: place.canPost,
		paged: cursor !== null,
		profile: place.profile(),
		threads: place.threads(cursor),
		receipts: place.receipts(placeRules.pageDefault),
		agents: organizationId
			? createAgents(platform.env)
					.list(organizationId)
					.then((page) => page.items.map(({ agentId, name }) => ({ agentId, name })))
			: Promise.resolve([])
	};
};

// Shape only; the thread rules belong to the domain and are applied by the use case.
const threadForm = createValidator<{ title: string; body: string; as?: string }>({
	type: 'object',
	properties: {
		title: { type: 'string', maxLength: placeRules.threadTitleMax * 2 },
		body: { type: 'string', maxLength: placeRules.bodyMax * 2 },
		as: { type: 'string', maxLength: 64 }
	},
	required: ['title', 'body'],
	additionalProperties: false,
	errorMessage: 'A thread needs a title and a body.'
});

export const actions: Actions = {
	async thread({ request, locals, params, platform }) {
		if (!locals.user) redirect(303, '/login');
		if (!platform)
			return fail(503, { message: 'Platform bindings are unavailable.', failed: true });

		const parsed = threadForm.parse(formDataToObject(await request.formData()));
		if (!parsed.ok) return fail(400, { message: parsed.message, failed: true });
		const { as, title, body } = parsed.value;

		const actor = await resolveActor(platform.env, locals, as);
		if (!actor.ok) return fail(actor.status, { message: actor.message, failed: true });

		const opened = await createPlaces(platform.env).open(actor.viewer, params.place);
		if (!opened.ok)
			return fail(statusOf(opened.error), { message: opened.error.message, failed: true });

		const started = await opened.value.startThread({ title, body });
		if (!started.ok)
			return fail(statusOf(started.error), { message: started.error.message, failed: true });

		redirect(303, `/app/places/${opened.value.listing.placeId}/${started.value.thread.threadId}`);
	}
};
