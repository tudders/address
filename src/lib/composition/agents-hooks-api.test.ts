import { beforeEach, describe, expect, it, vi } from 'vitest';

import type {
	HookDeliveryInput,
	HookReceived,
	AgentHomes
} from '$lib/modules/agents/ports/agent-homes';
import { verifyDelivery } from '$lib/modules/agents/adapters/cloudflare/hook-signature';
import { receiveHook } from '$lib/modules/agents/application/receive-hook';

// Route-level checks for webhooks (agents stage 7): a delivery through `/hooks/agents/<a>/<h>` with
// the home's real signature check, and the hooks API's permissions. They live here, not beside the
// routes, because `architecture:check` forbids anything under src/routes from importing a
// `+server.ts`. The home is a fake that keeps hooks and deliveries as the agents module's does.

const agentId = '01m9dg51rbfpnpkgmptc3wxkxv';

// The published Standard Webhooks test vector (standard-webhooks/standard-webhooks, the libraries'
// shared tests): this secret, id, timestamp, and body sign to this signature.
const vector = {
	secret: 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw',
	id: 'msg_p5jXN8AQM9LWM0D4loKWxJek',
	timestamp: 1614265330,
	body: '{"test": 2432232314}',
	signature: 'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE='
};

let now = new Date(vector.timestamp * 1000);

// --- a home holding one hook, as the agents module's does ----------------------------------------

interface FakeHook {
	secret: string;
	revoked: boolean;
	capped: boolean;
}

const hooks = new Map<string, FakeHook>();
/** webhook-id → the body it first arrived with. */
const delivered = new Map<string, string>();
const homeCalls: HookDeliveryInput[] = [];

async function homeReceive(id: string, input: HookDeliveryInput): Promise<HookReceived> {
	homeCalls.push(input);
	const hook = id === agentId && input.hookId ? hooks.get(input.hookId) : undefined;
	if (!hook) return { ok: false, reason: 'hook_not_found' };
	if (hook.revoked) return { ok: false, reason: 'hook_revoked' };
	if (input.delivery.scheme !== 'v1') return { ok: false, reason: 'invalid_signature' };
	const verdict = await verifyDelivery(hook.secret, input.delivery, input.at);
	if (verdict !== 'ok') return { ok: false, reason: verdict };
	const first = delivered.get(input.delivery.id);
	if (first !== undefined && first !== input.delivery.body)
		return { ok: false, reason: 'conflict' };
	delivered.set(input.delivery.id, input.delivery.body);
	return {
		ok: true,
		arrived: {
			item: { id: `item-${input.delivery.id}`, trust: 'instruction' },
			receipt: { id: `receipt-${input.delivery.id}` },
			duplicate: first !== undefined
		} as never,
		hook: { id: input.hookId!, trust: 'instruction', givenTo: 'Zapier' },
		capped: hook.capped
	};
}

const homes = { receiveHook: homeReceive } as unknown as AgentHomes;

// --- the agents module, with the hooks API's use cases recorded --------------------------------------

const issueHook = vi.fn();
const revokeHook = vi.fn();
const listHooks = vi.fn();
const legacyHook = vi.fn();

vi.mock('$lib/modules/agents/server', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/modules/agents/server')>();
	return {
		...actual,
		createAgents: () => ({
			receiveHook: (input: Parameters<typeof receiveHook>[1]) =>
				receiveHook({ homes, now: () => now }, input),
			issueHook,
			revokeHook,
			open: (_organizationId: string, id: string) =>
				actual.isAgentId(id) ? { agentId: id, hooks: listHooks, legacyHook } : null
		})
	};
});

const deliveryRoute = await import('../../routes/hooks/agents/[agent]/[hook]/+server');
const hooksRoute = await import('../../routes/api/agents/[agent]/hooks/+server');
const hookRoute = await import('../../routes/api/agents/[agent]/hooks/[hookId]/+server');
const legacyRoute = await import('../../routes/api/agents/[agent]/hook/+server');

type Handler = (event: never) => Promise<Response>;

const points: { blobs: string[] }[] = [];
const platform = {
	env: {
		APP_ENV: 'production',
		METRICS: { writeDataPoint: (point: { blobs: string[] }) => points.push(point) }
	}
} as unknown as App.Platform;

beforeEach(() => {
	now = new Date(vector.timestamp * 1000);
	hooks.clear();
	delivered.clear();
	homeCalls.length = 0;
	points.length = 0;
	hooks.set('h1', { secret: vector.secret, revoked: false, capped: false });
	for (const mock of [issueHook, revokeHook, listHooks, legacyHook]) mock.mockReset();
});

function deliver(body: string, headers: Record<string, string>, hookId = 'h1'): Promise<Response> {
	const request = new Request(`https://address.example/hooks/agents/${agentId}/${hookId}`, {
		method: 'POST',
		headers,
		body
	});
	return (deliveryRoute.POST as unknown as Handler)({
		request,
		platform,
		params: { agent: agentId, hook: hookId }
	} as never);
}

const signed = (overrides: Partial<Record<string, string>> = {}) => ({
	'webhook-id': vector.id,
	'webhook-timestamp': String(vector.timestamp),
	'webhook-signature': vector.signature,
	...overrides
});

async function errorOf(response: Response) {
	return ((await response.json()) as { error: { code: string } }).error.code;
}

/** The `security` points written, as `gate/reason`. Never a body, an id, or a secret. */
const securityPoints = () =>
	points.filter((point) => point.blobs[0] === 'security').map((p) => `${p.blobs[2]}/${p.blobs[5]}`);

describe('a delivery to an issued hook', () => {
	it('accepts the published Standard Webhooks test vector', async () => {
		const response = await deliver(vector.body, signed());
		expect(response.status).toBe(202);
		expect(await response.json()).toEqual({
			id: `item-${vector.id}`,
			receiptId: `receipt-${vector.id}`,
			duplicate: false,
			trust: 'instruction'
		});
		expect(securityPoints()).toEqual([]);
	});

	it('refuses a signature made with another secret, storing nothing', async () => {
		hooks.set('h1', {
			secret: 'whsec_' + btoa('another secret, 32 bytes long!!!'),
			revoked: false,
			capped: false
		});
		const response = await deliver(vector.body, signed());
		expect(response.status).toBe(401);
		expect(await errorOf(response)).toBe('invalid_signature');
		expect(delivered.size).toBe(0);
		expect(securityPoints()).toEqual(['arrival_refused/invalid_signature']);
	});

	it('refuses a tampered body', async () => {
		const response = await deliver('{"test": 2432232315}', signed());
		expect(response.status).toBe(401);
		expect(await errorOf(response)).toBe('invalid_signature');
		expect(delivered.size).toBe(0);
	});

	it('accepts the vector when one of several signatures matches', async () => {
		const response = await deliver(
			vector.body,
			signed({ 'webhook-signature': `v1,Zm9vYmFy ${vector.signature}` })
		);
		expect(response.status).toBe(202);
	});

	it('refuses a timestamp six minutes either side of now, before calling the home', async () => {
		for (const shift of [6 * 60, -6 * 60]) {
			now = new Date((vector.timestamp + shift) * 1000);
			const response = await deliver(vector.body, signed());
			expect(response.status).toBe(401);
			expect(await errorOf(response)).toBe('stale_signature');
		}
		expect(homeCalls).toEqual([]);
		expect(securityPoints()).toEqual([
			'arrival_refused/stale_signature',
			'arrival_refused/stale_signature'
		]);
	});

	it('answers an exact replay 202 duplicate, writing nothing new', async () => {
		await deliver(vector.body, signed());
		const again = await deliver(vector.body, signed());
		expect(again.status).toBe(202);
		expect(await again.json()).toMatchObject({ duplicate: true, id: `item-${vector.id}` });
		expect(delivered.size).toBe(1);
	});

	it('answers 409 conflict for the same webhook-id with a different body', async () => {
		await deliver(vector.body, signed());
		const body = '{"test": 1}';
		const { signV1 } = await import('$lib/modules/agents/adapters/cloudflare/hook-signature');
		const signature = await signV1(vector.secret, vector.id, vector.timestamp, body);
		const response = await deliver(body, signed({ 'webhook-signature': signature }));
		expect(response.status).toBe(409);
		expect(await errorOf(response)).toBe('conflict');
		expect(delivered.get(vector.id)).toBe(vector.body);
		expect(securityPoints()).toEqual(['arrival_refused/conflict']);
	});

	it('answers 400 invalid_arrival without calling the home when a header is missing', async () => {
		for (const missing of ['webhook-id', 'webhook-timestamp', 'webhook-signature']) {
			const headers: Record<string, string> = signed();
			delete headers[missing];
			const response = await deliver(vector.body, headers);
			expect(response.status).toBe(400);
			expect(await errorOf(response)).toBe('invalid_arrival');
		}
		expect(homeCalls).toEqual([]);
	});

	it('answers 413 for a payload over 64 KiB', async () => {
		const response = await deliver('x'.repeat(64 * 1024 + 1), signed());
		expect(response.status).toBe(413);
		expect(homeCalls).toEqual([]);
	});

	it('answers 410 for a revoked hook and 404 for an unknown one', async () => {
		hooks.set('h1', { secret: vector.secret, revoked: true, capped: false });
		const revoked = await deliver(vector.body, signed());
		expect(revoked.status).toBe(410);
		expect(await errorOf(revoked)).toBe('hook_revoked');

		const unknown = await deliver(vector.body, signed(), 'h2');
		expect(unknown.status).toBe(404);
		expect(await errorOf(unknown)).toBe('hook_not_found');
		expect(securityPoints()).toEqual([
			'arrival_refused/hook_revoked',
			'arrival_refused/hook_not_found'
		]);
	});

	it('answers 202 for a delivery over the cap, and meters it once', async () => {
		hooks.set('h1', { secret: vector.secret, revoked: false, capped: true });
		expect((await deliver(vector.body, signed())).status).toBe(202);
		expect((await deliver(vector.body, signed())).status).toBe(202);
		expect(securityPoints()).toEqual(['hook_cap/']);
	});

	it('never puts the webhook-id, the body, or the secret in a point', async () => {
		hooks.set('h1', { secret: vector.secret, revoked: true, capped: false });
		await deliver(vector.body, signed());
		const written = JSON.stringify(points);
		expect(written).not.toContain(vector.id);
		expect(written).not.toContain('2432232314');
		expect(written).not.toContain('MfKQ9r8');
	});
});

// --- the hooks API's permissions --------------------------------------------------------------------

function localsAs(role: 'admin' | 'user') {
	return {
		user: { id: 'user-1' },
		session: { activeOrganizationId: 'org-a' },
		organisationRole: async () => role
	} as unknown as App.Locals;
}

const at = new Date('2026-12-12T10:00:00Z');
const hook = {
	id: '3kq9m2v7x4t8w1hc',
	givenTo: 'Zapier: allotment form',
	label: null,
	trust: 'instruction',
	scope: { tools: ['post'], places: ['place:p-swap'] },
	dailyTurns: 20,
	scheme: 'v1',
	issuedAt: at,
	revokedAt: null
};

function call(
	handler: unknown,
	method: string,
	path: string,
	locals: App.Locals,
	params: Record<string, string>,
	body?: unknown
) {
	const request = new Request(`https://address.example${path}`, {
		method,
		headers: body === undefined ? {} : { 'content-type': 'application/json' },
		body: body === undefined ? undefined : JSON.stringify(body)
	});
	return (handler as Handler)({
		request,
		url: new URL(request.url),
		locals,
		platform,
		params
	} as never);
}

const hooksPath = `/api/agents/${agentId}/hooks`;

describe('the hooks API', () => {
	it('lets an admin issue a hook, answering 201 with its secret once and its URL', async () => {
		issueHook.mockResolvedValue({
			ok: true,
			value: { hook, secret: 'whsec_abc', receipt: { id: 'r-grant' } }
		});
		const response = await call(
			hooksRoute.POST,
			'POST',
			hooksPath,
			localsAs('admin'),
			{ agent: agentId },
			{
				givenTo: 'Zapier: allotment form',
				trust: 'instruction',
				tools: ['post'],
				places: ['allotment-swap']
			}
		);
		expect(response.status).toBe(201);
		const body = (await response.json()) as { hook: { url: string }; secret: string };
		expect(body.secret).toBe('whsec_abc');
		expect(body.hook.url).toBe(`https://address.example/hooks/agents/${agentId}/${hook.id}`);
		expect(issueHook).toHaveBeenCalledWith(
			expect.objectContaining({ agentId, organizationId: 'org-a', userId: 'user-1' })
		);
	});

	it('answers a member 403 forbidden on issuing and revoking, and changes nothing', async () => {
		const issue = await call(
			hooksRoute.POST,
			'POST',
			hooksPath,
			localsAs('user'),
			{ agent: agentId },
			{ givenTo: 'Contact form' }
		);
		expect(issue.status).toBe(403);
		expect(await errorOf(issue)).toBe('forbidden');

		const revoke = await call(
			hookRoute.DELETE,
			'DELETE',
			`${hooksPath}/${hook.id}`,
			localsAs('user'),
			{
				agent: agentId,
				hookId: hook.id
			}
		);
		expect(revoke.status).toBe(403);
		expect(issueHook).not.toHaveBeenCalled();
		expect(revokeHook).not.toHaveBeenCalled();
	});

	it('lets any member list the hooks, with no secret in any item', async () => {
		listHooks.mockResolvedValue({
			items: [{ ...hook, turnsToday: 2, lastDeliveryAt: at }],
			next: null
		});
		const response = await call(hooksRoute.GET, 'GET', hooksPath, localsAs('user'), {
			agent: agentId
		});
		expect(response.status).toBe(200);
		const body = (await response.json()) as { items: Record<string, unknown>[] };
		expect(body.items[0]).toMatchObject({ id: hook.id, turnsToday: 2, trust: 'instruction' });
		expect(JSON.stringify(body)).not.toContain('secret');
	});

	it('lets an admin revoke, answering with the hook and the receipt', async () => {
		revokeHook.mockResolvedValue({
			ok: true,
			value: { hook: { ...hook, revokedAt: at }, receipt: { id: 'r-revoke' } }
		});
		const response = await call(
			hookRoute.DELETE,
			'DELETE',
			`${hooksPath}/${hook.id}`,
			localsAs('admin'),
			{ agent: agentId, hookId: hook.id }
		);
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			hook: { id: hook.id, revokedAt: at.toISOString() },
			receipt: { id: 'r-revoke' }
		});
		expect(revokeHook).toHaveBeenCalledWith(
			expect.objectContaining({ hookId: hook.id, userId: 'user-1' })
		);
	});

	it('passes on invalid_hook as 400', async () => {
		const { InvalidHookRequestError } = await import('$lib/modules/agents/server');
		issueHook.mockResolvedValue({
			ok: false,
			error: new InvalidHookRequestError('No place called nowhere in this organisation.')
		});
		const response = await call(
			hooksRoute.POST,
			'POST',
			hooksPath,
			localsAs('admin'),
			{ agent: agentId },
			{ givenTo: 'Zapier', trust: 'instruction', tools: ['post'], places: ['nowhere'] }
		);
		expect(response.status).toBe(400);
		expect(await errorOf(response)).toBe('invalid_hook');
	});
});

describe('the legacy hook API', () => {
	const legacyPath = `/api/agents/${agentId}/hook`;

	it('answers 410 gone to a rotation, naming /hooks', async () => {
		const response = await call(
			legacyRoute.POST,
			'POST',
			legacyPath,
			localsAs('admin'),
			{
				agent: agentId
			},
			{}
		);
		expect(response.status).toBe(410);
		const { error } = (await response.json()) as { error: { code: string; message: string } };
		expect(error.code).toBe('gone');
		expect(error.message).toContain(`/api/agents/${agentId}/hooks`);
	});

	it("shows an admin the legacy hook's URL and secret, as content", async () => {
		legacyHook.mockResolvedValue({ secret: 'old-secret', createdAt: at, revokedAt: null });
		const response = await call(legacyRoute.GET, 'GET', legacyPath, localsAs('admin'), {
			agent: agentId
		});
		expect(await response.json()).toEqual({
			url: `https://address.example/hooks/agents/${agentId}`,
			secret: 'old-secret',
			createdAt: at.toISOString(),
			trust: 'content',
			revokedAt: null
		});
	});

	it('is 404 with no legacy hook, and 403 to a member', async () => {
		legacyHook.mockResolvedValue(null);
		const none = await call(legacyRoute.GET, 'GET', legacyPath, localsAs('admin'), {
			agent: agentId
		});
		expect(none.status).toBe(404);
		const member = await call(legacyRoute.GET, 'GET', legacyPath, localsAs('user'), {
			agent: agentId
		});
		expect(member.status).toBe(403);
	});
});
