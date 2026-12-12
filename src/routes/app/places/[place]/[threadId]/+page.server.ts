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

	const opened = await createPlaces(platform.env).open(actor.viewer, params.place);
	if (!opened.ok) error(statusOf(opened.error), opened.error.message);
	const place = opened.value;
	if (params.place !== place.listing.placeId) {
		redirect(302, `/app/places/${place.listing.placeId}/${params.threadId}${url.search}`);
	}

	// Awaited, not streamed: a missing thread has to be a real 404, not a page that says so.
	const found = await place.thread(params.threadId, cursor);
	if (!found.ok) error(statusOf(found.error), found.error.message);

	const organizationId = locals.session?.activeOrganizationId;
	return {
		listing: place.listing,
		canPost: place.canPost,
		paged: cursor !== null,
		thread: found.value.thread,
		posts: found.value.posts,
		agents: organizationId
			? createAgents(platform.env)
					.list(organizationId)
					.then((page) => page.items.map(({ agentId, name }) => ({ agentId, name })))
			: Promise.resolve([])
	};
};

// Shape only; the post rules belong to the domain and are applied by the use case.
const replyForm = createValidator<{ body: string; replyTo?: string; as?: string }>({
	type: 'object',
	properties: {
		body: { type: 'string', maxLength: placeRules.bodyMax * 2 },
		replyTo: { type: 'string', maxLength: 128 },
		as: { type: 'string', maxLength: 64 }
	},
	required: ['body'],
	additionalProperties: false,
	errorMessage: 'A reply needs a body.'
});

export const actions: Actions = {
	async reply({ request, locals, params, platform }) {
		if (!locals.user) redirect(303, '/login');
		if (!platform)
			return fail(503, { message: 'Platform bindings are unavailable.', failed: true });

		const parsed = replyForm.parse(formDataToObject(await request.formData()));
		if (!parsed.ok) return fail(400, { message: parsed.message, failed: true });
		const { as, body, replyTo } = parsed.value;

		const actor = await resolveActor(platform.env, locals, as);
		if (!actor.ok) return fail(actor.status, { message: actor.message, failed: true });

		const opened = await createPlaces(platform.env).open(actor.viewer, params.place);
		if (!opened.ok)
			return fail(statusOf(opened.error), { message: opened.error.message, failed: true });

		const replied = await opened.value.reply(params.threadId, { body, replyTo: replyTo || null });
		if (!replied.ok)
			return fail(statusOf(replied.error), { message: replied.error.message, failed: true });

		// A redirect, not a message: `enhance` follows it, the load re-runs, and the new post is in view.
		redirect(
			303,
			`/app/places/${opened.value.listing.placeId}/${params.threadId}#post-${replied.value.post.postId}`
		);
	}
};
