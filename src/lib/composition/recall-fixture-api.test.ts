import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { RecallFixtureOptions } from '$lib/modules/agents/server';

// The test-only recall fixture route (recall R2, E2E.md "The fixture"): it loads only where the
// Worker runs with APP_ENV=test, and anywhere else answers as a route that does not exist, before
// it reads the session, the body, or the home. The home refuses again on its own (agent-home.do.ts).

const agentId = '01m9dg51rbfpnpkgmptc3wxkxv';
const loadRecallFixture = vi.fn(async (options?: RecallFixtureOptions) => ({
	items: 1000 + (options?.history ?? 0),
	claims: 1234,
	extractedThrough: 1000
}));

// The agents API's own helpers stand in for the real ones, which load the whole agents module (and
// took most of a minute to import in the full suite): signed in or 401, and the caller's agent.
vi.mock('$lib/composition/agents-api', async () => {
	const { ApiRefusal, respondWith } = await import('./json-api');
	return {
		respond: (work: () => Promise<Response>) => respondWith('test', () => null, work),
		ownerOf: (_platform: unknown, locals: App.Locals) => {
			if (!locals.user) throw new ApiRefusal(401, 'unauthenticated', 'Sign in.');
			return { organizationId: 'org-a', userId: locals.user.id };
		},
		openOwned: (_owner: unknown, id: string) => ({ agentId: id, loadRecallFixture })
	};
});

const route = await import('../../routes/api/test/agents/[agent]/recall-fixture/+server');

type Handler = (event: never) => Promise<Response>;

const signedIn = {
	user: { id: 'user-1' },
	session: { activeOrganizationId: 'org-a' },
	organisationRole: async () => 'user'
} as unknown as App.Locals;

function post(appEnv: string, body: unknown, locals: App.Locals = signedIn) {
	const request = new Request(`https://address.example/api/test/agents/${agentId}/recall-fixture`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body)
	});
	return (route.POST as unknown as Handler)({
		request,
		locals,
		platform: { env: { APP_ENV: appEnv } } as unknown as App.Platform,
		params: { agent: agentId }
	} as never);
}

describe('POST /api/test/agents/<id>/recall-fixture', () => {
	beforeEach(() => loadRecallFixture.mockClear());

	it.each(['production', 'development', ''])('is not found where APP_ENV is %j', async (env) => {
		const response = await post(env, { challengeBy: 'agent' });
		expect(response.status).toBe(404);
		expect(loadRecallFixture).not.toHaveBeenCalled();
	});

	it('loads the fixture with the options given, where APP_ENV is test', async () => {
		const options = {
			challengeBy: 'owner',
			unextracted: 5,
			reads: [
				{ forum: 'assignments', thread: 't1', version: 3, topics: ['outage'], at: '2026-07-22' }
			]
		};
		const response = await post('test', options);
		expect(response.status).toBe(201);
		expect(await response.json()).toEqual({ items: 1000, claims: 1234, extractedThrough: 1000 });
		expect(loadRecallFixture).toHaveBeenCalledWith(options);
	});

	it('asks for a signed-in member, and refuses an option it does not know', async () => {
		const anonymous = { user: null, session: null } as unknown as App.Locals;
		expect((await post('test', {}, anonymous)).status).toBe(401);
		expect((await post('test', { everything: true })).status).toBe(400);
		expect((await post('test', { forums: { general: 'p1' } })).status).toBe(400);
		expect(loadRecallFixture).not.toHaveBeenCalled();
	});
});
