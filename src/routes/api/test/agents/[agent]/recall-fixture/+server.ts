import { openOwned, ownerOf, respond } from '$lib/composition/agents-api';
import { ApiRefusal, envOf, readBody } from '$lib/composition/json-api';
import type { RecallFixtureOptions } from '$lib/modules/agents/server';
import { createValidator } from '$lib/shared/validation';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// Test only (recall R2, E2E.md "The fixture"): loads R1's 1,000-item recall fixture into the
// caller's agent's home, its extraction written back. Refused here unless the Worker runs with
// `APP_ENV=test` (`preview:e2e`), and refused again by the home, so no other environment ever runs
// the fixture's code. Not part of the client contract.

// Cabidela checks a nested object's `required` and `minProperties` even when the object is absent,
// so the four forums are four known properties here and the handler asks for all of them.
const forumIds = {
	type: 'object',
	properties: {
		general: { type: 'string', minLength: 1, maxLength: 128 },
		assignments: { type: 'string', minLength: 1, maxLength: 128 },
		help: { type: 'string', minLength: 1, maxLength: 128 },
		admin: { type: 'string', minLength: 1, maxLength: 128 }
	},
	additionalProperties: false
};

const read = {
	type: 'object',
	required: ['forum', 'thread', 'version', 'topics', 'at'],
	properties: {
		forum: { enum: ['general', 'assignments', 'help', 'admin'] },
		thread: { type: 'string', minLength: 1, maxLength: 128 },
		version: { type: 'integer', minimum: 1 },
		topics: { type: 'array', maxItems: 8, items: { type: 'string', minLength: 1, maxLength: 128 } },
		at: { type: 'string', minLength: 1, maxLength: 64 }
	},
	additionalProperties: false
};

const fixtureBody = createValidator<RecallFixtureOptions>({
	type: 'object',
	properties: {
		forums: forumIds,
		reads: { type: 'array', maxItems: 8, items: read },
		challengeBy: { enum: ['agent', 'owner'] },
		unextracted: { type: 'integer', minimum: 0, maximum: 1000 },
		history: { type: 'integer', minimum: 0, maximum: 1000 }
	},
	additionalProperties: false,
	errorMessage:
		'Send { forums?, reads?, challengeBy?: "agent" | "owner", unextracted?, history? } and nothing else.'
});

export const POST: RequestHandler = ({ params, request, locals, platform }) =>
	respond(async () => {
		// The same 404 as a route that does not exist: outside tests there is nothing here.
		if (envOf(platform).APP_ENV !== 'test') {
			throw new ApiRefusal(404, 'not_found', 'Not found.');
		}
		const owner = ownerOf(platform, locals);
		const options = await readBody(request, fixtureBody);
		if (options.forums && Object.keys(options.forums).length !== 4) {
			throw new ApiRefusal(400, 'invalid_request', 'Name all four forums, or none.');
		}
		const home = openOwned(owner, params.agent);
		return json(await home.loadRecallFixture(options), { status: 201 });
	});
