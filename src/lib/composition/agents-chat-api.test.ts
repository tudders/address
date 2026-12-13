import { beforeEach, describe, expect, it, vi } from 'vitest';

// Route-level checks for the conversation's two reads (agents stage 8): the latest page, and the
// change feed's strict cursor. They live here, not beside the routes, because `architecture:check`
// forbids anything under src/routes from importing a `+server.ts`. Which cursors the home refuses is
// proved with the home (`inbox-schema`, `agent-store`); here, that a refusal reaches a client as
// `400 invalid_cursor` and never as a replay.

const messages = vi.fn();
const latest = vi.fn();

vi.mock('$lib/modules/agents/server', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/modules/agents/server')>();
	return {
		...actual,
		createAgents: () => ({
			open: (_organizationId: string, agentId: string) =>
				actual.isAgentId(agentId) ? { agentId, messages, latest } : null
		})
	};
});

const { InvalidCursorError } = await import('$lib/modules/agents/server');
const feedRoute = await import('../../routes/api/agents/[agent]/messages/+server');
const latestRoute = await import('../../routes/api/agents/[agent]/messages/latest/+server');

type Handler = (event: never) => Promise<Response>;

const agentId = '01m9dg51rbfpnpkgmptc3wxkxv';
const platform = { env: {} } as unknown as App.Platform;
const member = {
	user: { id: 'user-1' },
	session: { activeOrganizationId: 'org-a' },
	organisationRole: async () => 'user'
} as unknown as App.Locals;

function get(route: { GET: unknown }, path: string, locals: App.Locals = member) {
	return (route.GET as Handler)({
		url: new URL(`https://address.example/api/agents/${agentId}/${path}`),
		locals,
		platform,
		params: { agent: agentId }
	} as never);
}

async function errorOf(response: Response) {
	return ((await response.json()) as { error: { code: string; message: string } }).error;
}

const reply = {
	id: 'm-2',
	agent: `agent:${agentId}`,
	author: `agent:${agentId}`,
	body: 'Hello.',
	createdAt: new Date('2026-12-13T10:00:00Z'),
	causeId: 'm-1',
	status: 'delivered',
	reason: null,
	clientId: null,
	answering: null,
	cursor: 'bTIuM3drZGtrdg'
};

beforeEach(() => {
	messages.mockReset();
	latest.mockReset();
});

describe('GET /api/agents/<id>/messages/latest', () => {
	it('answers the newest page: items, the cursor for the page above, and the head', async () => {
		latest.mockResolvedValue({ items: [reply], older: 'aDEyMy4zazl', head: 'bTIuM3drZGtrdg' });

		const response = await get(latestRoute, 'messages/latest');

		expect(response.status).toBe(200);
		expect(latest).toHaveBeenCalledWith(null, undefined);
		expect(await response.json()).toEqual({
			items: [{ ...reply, createdAt: '2026-12-13T10:00:00.000Z' }],
			older: 'aDEyMy4zazl',
			head: 'bTIuM3drZGtrdg'
		});
	});

	it('passes `before` and `limit` on', async () => {
		latest.mockResolvedValue({ items: [], older: null, head: 'bTAuM3drZGtrdg' });

		await get(latestRoute, 'messages/latest?before=aDEyMy4zazl&limit=20');

		expect(latest).toHaveBeenCalledWith('aDEyMy4zazl', 20);
	});

	it('answers a bad `before` with 400 invalid_cursor', async () => {
		latest.mockRejectedValue(new InvalidCursorError());

		const response = await get(latestRoute, 'messages/latest?before=garbage');

		expect(response.status).toBe(400);
		expect(await errorOf(response)).toEqual({
			code: 'invalid_cursor',
			message:
				'That cursor did not come from this conversation. Start again from the latest messages.'
		});
	});

	it('accepts only `before` and `limit`: `after` and `cursor` are refused, never ignored', async () => {
		for (const query of ['after=bTIuM3drZGtrdg', 'cursor=abc', 'limit=ten']) {
			const response = await get(latestRoute, `messages/latest?${query}`);

			expect(response.status).toBe(400);
			expect((await errorOf(response)).code).toBe('invalid_request');
		}
		expect(latest).not.toHaveBeenCalled();
	});

	it('refuses no session with 401, and an id that names no agent with 404', async () => {
		const signedOut = await get(latestRoute, 'messages/latest', {
			user: null,
			session: null
		} as App.Locals);
		const noAgent = await (latestRoute.GET as unknown as Handler)({
			url: new URL('https://address.example/api/agents/nope/messages/latest'),
			locals: member,
			platform,
			params: { agent: 'nope' }
		} as never);

		expect(signedOut.status).toBe(401);
		expect(noAgent.status).toBe(404);
		expect(latest).not.toHaveBeenCalled();
	});
});

describe('GET /api/agents/<id>/messages', () => {
	it('answers a bad `after` with 400 invalid_cursor, and replays nothing', async () => {
		messages.mockRejectedValue(new InvalidCursorError());

		const response = await get(feedRoute, 'messages?after=garbage');

		expect(response.status).toBe(400);
		expect(await errorOf(response)).toEqual({
			code: 'invalid_cursor',
			message:
				'That cursor did not come from this conversation. Start again from the latest messages.'
		});
		// Asked once, with the cursor as given: never again from the start.
		expect(messages).toHaveBeenCalledTimes(1);
		expect(messages).toHaveBeenCalledWith('garbage', undefined);
	});

	it('still starts from the beginning with no `after`', async () => {
		messages.mockResolvedValue({ items: [reply], next: null });

		const response = await get(feedRoute, 'messages');

		expect(response.status).toBe(200);
		expect(messages).toHaveBeenCalledWith(null, undefined);
	});

	it('hands an empty `after` on as a cursor, for the home to refuse: only none means the start', async () => {
		messages.mockRejectedValue(new InvalidCursorError());

		const response = await get(feedRoute, 'messages?after=');

		expect(response.status).toBe(400);
		expect(messages).toHaveBeenCalledWith('', undefined);
	});

	it('hands a cursor on untouched, tagged or issued before stage 8', async () => {
		messages.mockResolvedValue({ items: [], next: null });

		// `m7` as stage 7 encoded it, with no tag: the home accepts it while it is not ahead.
		await get(feedRoute, 'messages?after=bTc&limit=50');
		await get(feedRoute, 'messages?after=bTcuM3drZGtrdg');

		expect(messages.mock.calls).toEqual([
			['bTc', 50],
			['bTcuM3drZGtrdg', undefined]
		]);
	});
});
