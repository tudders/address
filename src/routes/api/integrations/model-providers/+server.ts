import { keyHolderOf, providerView, respond } from '$lib/composition/model-keys-api';
import { readQuery } from '$lib/composition/json-api';
import { createValidator } from '$lib/shared/validation';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// The providers a model key can be connected to from a JSON body, with the credential fields each
// asks for (Q12.1). A short, fixed list from the app's catalogue: one page, no cursor. A provider
// that needs a browser redirect is not here.

const noQuery = createValidator<Record<string, never>>({
	type: 'object',
	properties: {},
	additionalProperties: false,
	errorMessage: 'This list takes no query.'
});

export const GET: RequestHandler = ({ url, locals, platform }) =>
	respond(async () => {
		const holder = keyHolderOf(platform, locals);
		readQuery(url, noQuery);
		return json({ items: [...holder.providers.values()].map(providerView) });
	});
