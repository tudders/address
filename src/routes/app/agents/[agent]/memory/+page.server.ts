// What one agent remembers, and what its owner lets it remember (recall R2, seam 6). A protocol
// adapter: the section's data streams from the home (ADR 0003), and each switch is a form action
// that reads one field, checks the admin permission server-side, and names the home's use case.

import { mayChangeAgents } from '$lib/composition/agents-api';
import {
	changeRecall,
	readRecall,
	recallChangeOf,
	recallSwitches,
	type RecallSwitch
} from '$lib/composition/recall-api';
import { scopeOf } from '$lib/composition/thinking-api';
import { AgentsError, createAgents, statusOf } from '$lib/modules/agents/server';
import { createValidator, formDataToObject } from '$lib/shared/validation';
import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params, platform }) => {
	if (!locals.user) redirect(303, '/login');
	if (!platform) error(503, 'Platform bindings are unavailable.');
	const organizationId = locals.session?.activeOrganizationId;
	if (!organizationId) error(404, 'Agent not found.');
	// One indexed directory read, which is also the ownership check, for the header; the permission is
	// the session's cached role. The memory section streams behind its own skeleton.
	const scope = await scopeOf(platform.env, organizationId, params.agent);
	const home = scope && createAgents(platform.env).open(organizationId, params.agent);
	if (!scope || !home) error(404, 'Agent not found.');
	return {
		agentId: scope.agent.id,
		name: scope.agent.name,
		canChange: await mayChangeAgents(locals, 'manage'),
		recall: readRecall(platform.env, organizationId, home)
	};
};

// Shape only: which switch, and what to turn it to.
const switchForm = createValidator<{ setting: RecallSwitch; value: 'true' | 'false' }>({
	type: 'object',
	properties: {
		setting: { type: 'string', enum: [...recallSwitches] },
		value: { type: 'string', enum: ['true', 'false'] }
	},
	required: ['setting', 'value'],
	additionalProperties: false,
	errorMessage: 'Choose a memory setting to turn on or off.'
});

const switchNames: Record<RecallSwitch, string> = {
	on: 'Remembering conversations',
	history: 'History from before remembering began',
	email: 'Remembering mail from others',
	webhook: 'Remembering webhooks that inform'
};

export const actions: Actions = {
	async change({ request, locals, params, platform }) {
		const user = locals.user;
		if (!user) redirect(303, '/login');
		if (!platform) return fail(503, { problem: 'Platform bindings are unavailable.' });

		const parsed = switchForm.parse(formDataToObject(await request.formData()));
		if (!parsed.ok) return fail(400, { problem: parsed.message });
		const { setting, value } = parsed.value;
		if (!(await mayChangeAgents(locals, 'manage'))) {
			return fail(403, {
				problem: 'Only an organisation admin can change what the agent remembers.'
			});
		}
		const organizationId = locals.session?.activeOrganizationId;
		const home = organizationId && createAgents(platform.env).open(organizationId, params.agent);
		if (!organizationId || !home) return fail(404, { problem: 'Agent not found.' });

		try {
			const change = recallChangeOf(setting, value === 'true');
			const recall = await changeRecall(platform.env, organizationId, home, change, user.id);
			return { recall, message: `${switchNames[setting]}: ${value === 'true' ? 'on' : 'off'}.` };
		} catch (cause) {
			if (cause instanceof AgentsError) return fail(statusOf(cause), { problem: cause.message });
			throw cause;
		}
	}
};
