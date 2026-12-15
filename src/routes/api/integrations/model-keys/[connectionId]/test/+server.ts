import {
	keyHolderOf,
	modelKeyOf,
	modelKeyView,
	refusalOf,
	requireConnectionPermission,
	respond
} from '$lib/composition/model-keys-api';
import { readBody } from '$lib/composition/json-api';
import { createValidator } from '$lib/shared/validation';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// Asks the provider whether a model key still works (Q12.1), and records the answer on the key: a
// key the provider refuses becomes `error`, one it accepts `active`. A rate limit or an outage says
// nothing about the key and changes nothing. An admin only, since it writes the key's status.

const emptyBody = createValidator<Record<string, never>>({
	type: 'object',
	properties: {},
	additionalProperties: false,
	errorMessage: 'Send an empty JSON object: {}.'
});

export const POST: RequestHandler = ({ params, request, locals, platform }) =>
	respond(async () => {
		const holder = keyHolderOf(platform, locals);
		await readBody(request, emptyBody);
		await requireConnectionPermission(locals, 'update');
		await modelKeyOf(holder, params.connectionId);

		const tested = await holder.integrations.test({
			organizationId: holder.organizationId,
			connectionId: params.connectionId
		});
		if (!tested.ok) throw refusalOf(tested.error);
		return json({ key: modelKeyView(tested.value, holder) });
	});
