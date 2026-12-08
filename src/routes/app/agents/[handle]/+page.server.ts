import { createAgents } from '$lib/modules/agents/server';
import { error, redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params, platform }) => {
	if (!locals.user) redirect(303, '/login');
	if (!platform) error(503, 'Platform bindings are unavailable.');
	const organizationId = locals.session?.activeOrganizationId;
	if (!organizationId) error(500, 'No active organisation for this session.');

	// Another organisation's agent and a missing one get the same answer.
	const home = await createAgents(platform.env).open(organizationId, params.handle);
	if (!home) error(404, 'Agent not found.');

	return { listing: home.listing, profile: home.profile, trail: home.trail };
};
