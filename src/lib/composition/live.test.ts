import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { LiveCloseReason } from '$lib/modules/agents/server';

// The live socket's upgrade, `GET /api/agents/<id>/live` (agents stage 8), through its route, and
// what follows a member's removal. They live here, not beside the route, because
// `architecture:check` forbids anything under src/routes from importing a `+server.ts`.
//
// Node has neither `WebSocketPair` nor a `101`, so the home's answer and the refusals are stand-ins
// with the statuses the helper branches on. A real `101` through SvelteKit is proved on preview.

const roleOf = vi.fn();
const live = vi.fn();
const closeViewer = vi.fn();

vi.mock('$lib/modules/auth/server', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/modules/auth/server')>();
	return { ...actual, createMembershipReader: () => ({ roleOf }) };
});

vi.mock('$lib/modules/agents/server', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/modules/agents/server')>();
	return {
		...actual,
		createAgents: () => ({
			closeViewer,
			open: (organizationId: string, agentId: string) =>
				actual.isAgentId(agentId)
					? {
							agentId,
							live: (viewer: unknown, request: Request) => live(organizationId, viewer, request)
						}
					: null
		})
	};
});

const { closeLiveViewer, membershipEventsFor, upgradeLive, workerSockets } = await import('./live');
const liveRoute = await import('../../routes/api/agents/[agent]/live/+server');

const agentId = '01m9dg51rbfpnpkgmptc3wxkxv';
const now = new Date('2026-12-13T10:00:00Z');
const points: { indexes: string[]; blobs: string[]; doubles: number[] }[] = [];
const platform = {
	env: {
		APP_ENV: 'production',
		DB: { name: "the request's D1 session" },
		METRICS: { writeDataPoint: (point: (typeof points)[number]) => points.push(point) }
	}
} as unknown as App.Platform;

const member = {
	user: { id: 'user-1' },
	session: {
		activeOrganizationId: 'org-a',
		// The cookie cache says admin. The upgrade must not take its word.
		activeOrganizationRole: 'admin',
		expiresAt: new Date('2026-12-20T10:00:00Z')
	}
} as unknown as App.Locals;

/** A stand-in for the accepted-and-closed socket: which reason it was closed with. */
const sockets = {
	refuse: (reason: LiveCloseReason) =>
		new Response(null, { status: 299, headers: { 'x-refused': reason } })
};

/** The home's `101`, as the adapter re-wraps it: here a 200, since Node cannot make a 101. */
const accepted = (catchUp = 0) =>
	new Response(null, { status: 200, headers: { 'x-live-catch-up': String(catchUp) } });

function upgrade(
	options: {
		locals?: App.Locals;
		query?: string;
		agent?: string;
		headers?: Record<string, string>;
		platform?: App.Platform;
	} = {}
) {
	const agent = options.agent ?? agentId;
	const url = new URL(`https://address.example/api/agents/${agent}/live${options.query ?? ''}`);
	return upgradeLive(
		{
			agentId: agent,
			url,
			request: new Request(url, { headers: options.headers ?? { upgrade: 'websocket' } }),
			locals: options.locals ?? member,
			platform: 'platform' in options ? options.platform : platform
		},
		sockets
	);
}

const refusedWith = (response: Response) => response.headers.get('x-refused');
/** The `live` points written, as `outcome` and `[resumeCode, gapMs, catchUp]`. */
const written = () => points.map((point) => [point.blobs[1], ...point.doubles]);

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(now);
	for (const mock of [roleOf, live, closeViewer]) mock.mockReset();
	points.length = 0;
	roleOf.mockResolvedValue('user');
	// A 101 in production; Node's `Response` refuses that status, so the stand-in marks itself.
	live.mockImplementation(async () => Object.defineProperty(accepted(), 'status', { value: 101 }));
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('GET /api/agents/<id>/live', () => {
	it('answers a plain GET with 426 upgrade_required, and reads nothing', async () => {
		const response = await upgrade({ headers: {} });

		expect(response.status).toBe(426);
		expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
			'upgrade_required'
		);
		expect(roleOf).not.toHaveBeenCalled();
		expect(live).not.toHaveBeenCalled();
		expect(points).toEqual([]);
	});

	it("refuses another site's page with 403 forbidden_origin: no socket, no read, no point", async () => {
		const response = await upgrade({
			headers: { upgrade: 'websocket', origin: 'https://evil.example' }
		});

		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({ error: { code: 'forbidden_origin' } });
		expect(response.headers.get('x-refused')).toBeNull();
		expect(roleOf).not.toHaveBeenCalled();
		expect(live).not.toHaveBeenCalled();
		expect(points).toHaveLength(0);
	});

	it("opens for the app's own origin, and for a client that sends none", async () => {
		const own = await upgrade({
			headers: { upgrade: 'websocket', origin: 'https://address.example' }
		});
		const none = await upgrade();

		expect(own.status).toBe(101);
		expect(none.status).toBe(101);
	});

	it('is the route: the handler hands the request to the same helper', async () => {
		const url = new URL(`https://address.example/api/agents/${agentId}/live`);
		type Handler = (event: never) => Promise<Response>;

		const response = await (liveRoute.GET as unknown as Handler)({
			params: { agent: agentId },
			request: new Request(url),
			url,
			locals: member,
			platform
		} as never);

		expect(response.status).toBe(426);
	});

	it('hands a member to the home, with the lease and the cursor, and meters the open', async () => {
		live.mockImplementation(async () =>
			Object.defineProperty(accepted(3), 'status', { value: 101 })
		);

		const response = await upgrade({ query: '?after=bTQ1Ni4zazl&resume=1006&gap=2500' });

		expect(response.status).toBe(101);
		expect(live).toHaveBeenCalledTimes(1);
		const [organizationId, viewer, request] = live.mock.calls[0];
		expect(organizationId).toBe('org-a');
		expect(viewer).toEqual({
			viewer: 'user:user-1',
			// Fifteen minutes: the session lasts longer.
			until: now.getTime() + 15 * 60 * 1000,
			after: 'bTQ1Ni4zazl'
		});
		expect((request as Request).headers.get('upgrade')).toBe('websocket');
		expect(written()).toEqual([['opened', 1006, 2500, 3]]);
		expect(points[0].indexes).toEqual([agentId]);
	});

	it('reads the member row from D1 even when the cookie cache carries a role', async () => {
		await upgrade();

		expect(roleOf).toHaveBeenCalledTimes(1);
		expect(roleOf).toHaveBeenCalledWith('org-a', 'user-1');
	});

	it('refuses someone the member row no longer knows with 4403, whatever the cookie says', async () => {
		roleOf.mockResolvedValue(null);

		const response = await upgrade();

		expect(refusedWith(response)).toBe('not_a_member');
		expect(live).not.toHaveBeenCalled();
		expect(written()).toEqual([['refused_member', 0, 0, 0]]);
	});

	it('refuses no session with 4401, before any read', async () => {
		const response = await upgrade({ locals: { user: null, session: null } as App.Locals });

		expect(refusedWith(response)).toBe('unauthenticated');
		expect(roleOf).not.toHaveBeenCalled();
		expect(live).not.toHaveBeenCalled();
		expect(written()).toEqual([['refused_session', 0, 0, 0]]);
	});

	it('refuses a session with no active organisation with 4403', async () => {
		const response = await upgrade({
			locals: { user: { id: 'user-1' }, session: {} } as unknown as App.Locals
		});

		expect(refusedWith(response)).toBe('not_a_member');
		expect(roleOf).not.toHaveBeenCalled();
		expect(written()).toEqual([['refused_member', 0, 0, 0]]);
	});

	it("turns the home's refusals into closes: 404, 400, and 429", async () => {
		const outcomes: [number, string, string][] = [
			[404, 'not_found', 'refused_agent'],
			[400, 'invalid_cursor', 'refused_cursor'],
			[429, 'too_many', 'refused_too_many']
		];
		for (const [status, reason, outcome] of outcomes) {
			points.length = 0;
			live.mockResolvedValueOnce(
				Response.json({ error: { code: reason, message: 'refused' } }, { status })
			);

			const response = await upgrade();

			expect(refusedWith(response)).toBe(reason);
			expect(written()).toEqual([[outcome, 0, 0, 0]]);
		}
	});

	it('refuses an id that can never name an agent with 4404, with no read and no point', async () => {
		const response = await upgrade({ agent: 'not-an-agent' });

		expect(refusedWith(response)).toBe('not_found');
		expect(roleOf).not.toHaveBeenCalled();
		expect(points).toEqual([]);
	});

	it('hands an empty `after` to the home as a cursor: only none means "no cursor"', async () => {
		await upgrade({ query: '?after=' });
		await upgrade();

		expect(live.mock.calls.map((call) => call[1].after)).toEqual(['', null]);
	});

	it('refuses an `after` too long to be a cursor with 4400', async () => {
		const response = await upgrade({ query: `?after=${'x'.repeat(2000)}` });

		expect(refusedWith(response)).toBe('invalid_cursor');
		expect(live).not.toHaveBeenCalled();
		expect(written()).toEqual([['refused_cursor', 0, 0, 0]]);
	});

	it('answers 503 home_unavailable when the home cannot be reached, as plain HTTP', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		live.mockRejectedValue(new Error('the home is unreachable'));

		const response = await upgrade();

		expect(response.status).toBe(503);
		expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
			'home_unavailable'
		);
		expect(points).toEqual([]);
	});

	it('answers 503 when the member row cannot be read: never a socket on an unchecked member', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		roleOf.mockRejectedValue(new Error('D1 is unreachable'));

		const response = await upgrade();

		expect(response.status).toBe(503);
		expect(live).not.toHaveBeenCalled();
	});

	it('answers 503 without platform bindings', async () => {
		const response = await upgrade({ platform: undefined });

		expect(response.status).toBe(503);
	});

	it('ends the lease with the session when that is sooner', async () => {
		const soon = new Date(now.getTime() + 60_000);

		await upgrade({
			locals: {
				user: { id: 'user-1' },
				session: { activeOrganizationId: 'org-a', expiresAt: soon }
			} as unknown as App.Locals
		});

		expect(live.mock.calls[0][1]).toMatchObject({ until: soon.getTime() });
	});

	it('meters only what a client can honestly report: a close code, and a gap capped at a day', async () => {
		await upgrade({ query: '?resume=banana&gap=-5' });
		await upgrade({ query: '?resume=99999&gap=999999999999' });
		await upgrade({ query: '?resume=4001&gap=0' });

		expect(written()).toEqual([
			['opened', 0, 0, 0],
			['opened', 0, 86_400_000, 0],
			['opened', 4001, 0, 0]
		]);
	});

	it('carries no viewer, cursor, or organisation in a point', async () => {
		await upgrade({ query: '?after=bTQ1Ni4zazl' });

		const text = JSON.stringify(points);
		expect(text).not.toContain('user-1');
		expect(text).not.toContain('org-a');
		expect(text).not.toContain('bTQ1Ni4zazl');
	});
});

describe('a refusal on the Worker', () => {
	it('accepts a socket, says why in a `closing` frame, and closes it with the code', () => {
		const calls: unknown[][] = [];
		const server = {
			accept: () => calls.push(['accept']),
			send: (data: string) => calls.push(['send', JSON.parse(data)]),
			close: (code: number, reason: string) => calls.push(['close', code, reason])
		};
		const client = { the: 'client end' };
		vi.stubGlobal(
			'WebSocketPair',
			class {
				0 = client;
				1 = server;
			}
		);
		const responses: unknown[] = [];
		vi.stubGlobal(
			'Response',
			class {
				constructor(body: unknown, init: unknown) {
					responses.push([body, init]);
				}
			}
		);

		workerSockets.refuse('not_a_member');

		expect(calls).toEqual([
			['accept'],
			[
				'send',
				{
					type: 'closing',
					error: {
						code: 'not_a_member',
						message: 'You are no longer a member of this organisation.'
					}
				}
			],
			['close', 4403, 'not_a_member']
		]);
		// The client's end goes back to the browser; the home never sees this pair.
		expect(responses).toEqual([[null, { status: 101, webSocket: client }]]);
	});
});

describe('closeLiveViewer', () => {
	it("closes the removed member's sockets on the organisation's agents, as `user:<id>`", async () => {
		closeViewer.mockResolvedValue({ agents: 2, closed: 3, failed: 0 });

		const closed = await closeLiveViewer(platform.env, 'org-a', 'ana');

		expect(closeViewer).toHaveBeenCalledTimes(1);
		expect(closeViewer).toHaveBeenCalledWith('org-a', 'user:ana');
		expect(closed).toEqual({ agents: 2, closed: 3, failed: 0 });
	});

	it('says so when a home could not be told, and still answers', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		closeViewer.mockResolvedValue({ agents: 3, closed: 1, failed: 2 });

		await expect(closeLiveViewer(platform.env, 'org-a', 'ana')).resolves.toMatchObject({
			failed: 2
		});
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('is what `auth` is given to tell of a removal', async () => {
		closeViewer.mockResolvedValue({ agents: 1, closed: 1, failed: 0 });

		await membershipEventsFor(platform.env).memberRemoved('org-a', 'ana');

		expect(closeViewer).toHaveBeenCalledWith('org-a', 'user:ana');
	});
});
