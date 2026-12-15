import {
	agentScope,
	canChangeThinking,
	memberOf,
	respond,
	settingsView
} from '$lib/composition/thinking-api';
import { ApiRefusal, readBody } from '$lib/composition/json-api';
import { createValidator } from '$lib/shared/validation';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// Reads an agent's key's model list from its provider now, rather than when the kept copy goes stale
// (models stage 1): after the provider adds a model, or to see whether a failing list reads again.
// The web Thinking page's "Refresh the list", as JSON. Every agent on the same key sees the new list.
// An admin only, as on the page. Answers with the agent's settings as they now read, so a client
// replaces what it shows in one step.

const emptyBody = createValidator<Record<string, never>>({
	type: 'object',
	properties: {},
	additionalProperties: false,
	errorMessage: 'Send an empty JSON object: {}.'
});

export const POST: RequestHandler = ({ request, locals, params, platform }) =>
	respond(async () => {
		const member = memberOf(platform, locals);
		await readBody(request, emptyBody);
		if (!(await canChangeThinking(locals))) {
			throw new ApiRefusal(
				403,
				'forbidden',
				'Only an organisation admin can refresh the model list.'
			);
		}
		const scope = await agentScope(member, params.agent);

		const list = await member.thinking.refreshModels(scope);
		if (list === null) {
			const view = await member.thinking.viewSettings(scope);
			if (!view.keyConnected) {
				throw new ApiRefusal(409, 'no_key', 'Choose a model key for this agent first.');
			}
		}
		// A list the provider could not give now is the kept copy (stale) or none: the same answer as
		// the page's, and what a model call would be refused with.
		if (!list || list.stale) {
			throw new ApiRefusal(
				503,
				'models_unlisted',
				"The model provider's list could not be read just now."
			);
		}
		const view = await member.thinking.viewSettings(scope);
		return json(settingsView(view, true));
	});
