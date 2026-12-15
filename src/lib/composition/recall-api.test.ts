import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { RecallChange, RecallStatus } from '$lib/modules/agents/client';

// The recall API (recall R2, seam 6): any member reads what the agent remembers and what history
// would cost; only an admin changes it, with a body of booleans and nothing else. Route-level checks
// live here, not beside the routes, because `architecture:check` forbids anything under src/routes
// from importing a `+server.ts`. The home is a stub (B's seam 4), and so is thinking's settings view.

const agentId = '01m9dg51rbfpnpkgmptc3wxkxv';
const tokensPerItem = { input: 2_000, output: 300 };

const recall = vi.fn<() => Promise<RecallStatus>>();
const changeRecall = vi.fn<(change: RecallChange, by: string) => Promise<RecallStatus>>();

vi.mock('$lib/modules/agents/server', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/modules/agents/server')>();
	return {
		...actual,
		// B records the measured figure (seam 6); the tests fix one so the estimate is exact.
		recallRules: { ...actual.recallRules, historyTokensPerItem: tokensPerItem },
		createAgents: () => ({
			find: async (organizationId: string, id: string) =>
				organizationId === 'org-a' && id === agentId
					? { agentId, name: 'Scout', jurisdiction: 'nz' }
					: null,
			open: (_organizationId: string, id: string) =>
				actual.isAgentId(id) ? { agentId: id, recall, changeRecall } : null
		})
	};
});

/** What thinking's settings view says the `extract` task runs on, and the key's list. */
let extract: { model: string | null; listed: { id: string; input: number; output: number }[] };
const viewSettings = vi.fn(async () => ({
	routes: [
		{ task: 'reply', models: ['lab/big'] },
		{ task: 'extract', models: extract.model ? [extract.model, 'lab/other'] : [] }
	],
	list: extract.listed.length
		? {
				models: extract.listed.map(({ id, input, output }) => ({
					id,
					pricing: { input, output, cachedInput: 0, cacheWrite: 0 }
				}))
			}
		: null
}));
vi.mock('$lib/composition/thinking', () => ({ thinkingFor: () => ({ viewSettings }) }));

const { AgentNotFoundError } = await import('$lib/modules/agents/server');
const { historyEstimate, measuredTokensPerItem, recallChangeOf, recallView } =
	await import('./recall-api');
type RecallView = import('./recall-api').RecallView;
const route = await import('../../routes/api/agents/[agent]/recall/+server');
const page = await import('../../routes/app/agents/[agent]/memory/+page.server');

const platform = { env: { APP_ENV: 'production' } } as unknown as App.Platform;

function localsAs(role: 'admin' | 'user' | null, signedIn = true) {
	return {
		user: signedIn ? { id: 'user-1' } : null,
		session: role === null ? { activeOrganizationId: null } : { activeOrganizationId: 'org-a' },
		organisationRole: async () => role
	} as unknown as App.Locals;
}

type Handler = (event: never) => Promise<Response>;

function get(locals: App.Locals, agent = agentId) {
	const request = new Request(`https://address.example/api/agents/${agent}/recall`);
	return (route.GET as unknown as Handler)({
		request,
		locals,
		platform,
		params: { agent }
	} as never);
}

function put(body: unknown, locals: App.Locals, contentType = 'application/json') {
	const request = new Request(`https://address.example/api/agents/${agentId}/recall`, {
		method: 'PUT',
		headers: { 'content-type': contentType },
		body: typeof body === 'string' ? body : JSON.stringify(body)
	});
	return (route.PUT as unknown as Handler)({
		request,
		locals,
		platform,
		params: { agent: agentId }
	} as never);
}

async function viewIn(response: Response) {
	return (await response.json()) as RecallView;
}

async function errorOf(response: Response) {
	return ((await response.json()) as { error: { code: string } }).error.code;
}

function status(overrides: Partial<RecallStatus> = {}): RecallStatus {
	return {
		settings: { on: true, history: false, content: { email: false, webhook: false } },
		updatedAt: null,
		updatedBy: null,
		remembered: { through: '2026-12-15T09:00:00.000Z', waiting: 3 },
		history: { items: 1_200, remaining: 1_200, pausedUntil: null },
		...overrides
	};
}

beforeEach(() => {
	recall.mockReset();
	changeRecall.mockReset();
	viewSettings.mockClear();
	extract = {
		model: 'anthropic/claude-haiku-5.5',
		// Micro-USD per million tokens: $0.10 in, $0.50 out.
		listed: [{ id: 'anthropic/claude-haiku-5.5', input: 100_000, output: 500_000 }]
	};
});

describe('historyEstimate', () => {
	it('prices the items left at the extract model, rounded up to a whole micro-dollar', () => {
		// 1,200 × (2,000 × 0.1 + 300 × 0.5) micro-USD = 1,200 × 350 = 420,000 (42 cents).
		expect(historyEstimate(1_200, { input: 100_000, output: 500_000 }, tokensPerItem)).toBe(
			420_000
		);
		expect(historyEstimate(1, { input: 1, output: 1 }, { input: 1, output: 1 })).toBe(1);
		expect(historyEstimate(0, { input: 100_000, output: 500_000 }, tokensPerItem)).toBe(0);
	});
});

describe('measuredTokensPerItem', () => {
	it('is no figure at all until history items have been measured', () => {
		expect(measuredTokensPerItem({ input: 0, output: 0 })).toBeNull();
		expect(measuredTokensPerItem(tokensPerItem)).toEqual(tokensPerItem);
	});
});

describe('recallView', () => {
	it('publishes exactly the documented fields', () => {
		const view = recallView({ ...status(), extra: 'never on the wire' } as RecallStatus, 420_000);
		expect(Object.keys(view).sort()).toEqual(
			[
				'historyEstimateMicroUsd',
				'remembered',
				'settings',
				'updatedAt',
				'updatedBy',
				'history'
			].sort()
		);
	});
});

describe('GET /api/agents/<id>/recall', () => {
	it('answers any member with the settings, progress, and what history would cost', async () => {
		recall.mockResolvedValue(status());
		const response = await get(localsAs('user'));

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			settings: { on: true, history: false, content: { email: false, webhook: false } },
			updatedAt: null,
			updatedBy: null,
			remembered: { through: '2026-12-15T09:00:00.000Z', waiting: 3 },
			history: { items: 1_200, remaining: 1_200, pausedUntil: null },
			historyEstimateMicroUsd: 420_000
		});
	});

	it('costs nothing more to read once history is done: no thinking read, an estimate of 0', async () => {
		recall.mockResolvedValue(status({ history: { items: 50, remaining: 0, pausedUntil: null } }));
		const body = await viewIn(await get(localsAs('user')));

		expect(body.historyEstimateMicroUsd).toBe(0);
		expect(viewSettings).not.toHaveBeenCalled();
	});

	it('has no estimate when the agent has no key, or its extract model is not on the list', async () => {
		recall.mockResolvedValue(status());
		extract = { model: null, listed: [] };
		expect((await viewIn(await get(localsAs('user')))).historyEstimateMicroUsd).toBeNull();

		extract = { model: 'lab/gone', listed: [{ id: 'lab/other', input: 1, output: 1 }] };
		expect((await viewIn(await get(localsAs('user')))).historyEstimateMicroUsd).toBeNull();
	});

	it('still answers when thinking cannot be read, with no estimate', async () => {
		recall.mockResolvedValue(status());
		const { LedgerUnavailableError } = await import('$lib/modules/thinking/server');
		viewSettings.mockRejectedValueOnce(new LedgerUnavailableError());
		const response = await get(localsAs('user'));

		expect(response.status).toBe(200);
		expect((await viewIn(response)).historyEstimateMicroUsd).toBeNull();
	});

	it('is 404 for an agent that is not the organisation’s, and for an id that cannot be one', async () => {
		recall.mockRejectedValue(new AgentNotFoundError());
		const missing = await get(localsAs('user'));
		expect(missing.status).toBe(404);
		expect(await errorOf(missing)).toBe('not_found');

		const malformed = await get(localsAs('user'), 'not-an-agent');
		expect(malformed.status).toBe(404);
	});

	it('needs a session and an active organisation', async () => {
		const anonymous = await get(localsAs('user', false));
		expect(anonymous.status).toBe(401);
		expect(await errorOf(anonymous)).toBe('unauthenticated');

		const homeless = await get(localsAs(null));
		expect(homeless.status).toBe(403);
		expect(await errorOf(homeless)).toBe('no_organisation');
	});
});

describe('PUT /api/agents/<id>/recall', () => {
	it('lets an admin change only what is sent, as `user:<id>`, and answers the new view', async () => {
		const changed = status({
			settings: { on: true, history: true, content: { email: true, webhook: false } },
			updatedAt: '2026-12-15T10:00:00.000Z',
			updatedBy: 'user:user-1'
		});
		changeRecall.mockResolvedValue(changed);
		const response = await put({ history: true, content: { email: true } }, localsAs('admin'));

		expect(response.status).toBe(200);
		expect(changeRecall).toHaveBeenCalledWith(
			{ history: true, content: { email: true } },
			'user:user-1'
		);
		const body = await viewIn(response);
		expect(body.settings).toEqual(changed.settings);
		expect(body.updatedBy).toBe('user:user-1');
		expect(body.historyEstimateMicroUsd).toBe(420_000);
	});

	it('refuses a member: 403, nothing changed', async () => {
		const response = await put({ on: false }, localsAs('user'));
		expect(response.status).toBe(403);
		expect(await errorOf(response)).toBe('forbidden');
		expect(changeRecall).not.toHaveBeenCalled();
	});

	it.each([
		['an empty body', {}],
		['an empty channel set', { content: {} }],
		['a string for a switch', { on: 'yes' }],
		['null for a switch', { history: null }],
		['an unknown field', { on: true, webSearch: false }],
		['an unknown channel', { content: { sms: true } }],
		['who changed it', { on: true, updatedBy: 'user:someone-else' }],
		['a list', [true]],
		['a list of channels', { content: [true] }]
	])('refuses %s with 400 invalid_request', async (_label, body) => {
		const response = await put(body, localsAs('admin'));
		expect(response.status).toBe(400);
		expect(await errorOf(response)).toBe('invalid_request');
		expect(changeRecall).not.toHaveBeenCalled();
	});

	it('refuses a body that is not JSON', async () => {
		const form = await put('on=false', localsAs('admin'), 'application/x-www-form-urlencoded');
		expect(form.status).toBe(415);
		const broken = await put('{ on: false', localsAs('admin'));
		expect(broken.status).toBe(400);
	});

	it('is 404 for an agent that is not the organisation’s', async () => {
		changeRecall.mockRejectedValue(new AgentNotFoundError());
		const response = await put({ on: false }, localsAs('admin'));
		expect(response.status).toBe(404);
	});
});

describe('recallChangeOf', () => {
	it('turns one switch of the Memory page into a change', () => {
		expect(recallChangeOf('on', false)).toEqual({ on: false });
		expect(recallChangeOf('history', true)).toEqual({ history: true });
		expect(recallChangeOf('email', true)).toEqual({ content: { email: true } });
		expect(recallChangeOf('webhook', false)).toEqual({ content: { webhook: false } });
	});
});

describe('the Memory page', () => {
	type Load = (event: never) => Promise<Record<string, unknown>>;
	type Act = (event: never) => Promise<unknown>;

	function load(locals: App.Locals, agent = agentId) {
		return (page.load as unknown as Load)({ locals, platform, params: { agent } } as never);
	}

	function change(fields: Record<string, string>, locals: App.Locals) {
		const body = new FormData();
		for (const [key, value] of Object.entries(fields)) body.set(key, value);
		const request = new Request(`https://address.example/app/agents/${agentId}/memory?/change`, {
			method: 'POST',
			body
		});
		return (page.actions.change as unknown as Act)({
			request,
			locals,
			platform,
			params: { agent: agentId }
		} as never);
	}

	it('paints the header at once and streams the section; members cannot change it', async () => {
		recall.mockResolvedValue(status());
		const data = await load(localsAs('user'));

		expect(data).toMatchObject({ agentId, name: 'Scout', canChange: false });
		expect(data.recall).toBeInstanceOf(Promise);
		expect((await data.recall) as RecallView).toMatchObject({ historyEstimateMicroUsd: 420_000 });
		expect((await load(localsAs('admin'))).canChange).toBe(true);
	});

	it('is not found for another organisation’s agent', async () => {
		await expect(load(localsAs('user'), '01m9dg51rbfpnpkgmptc3wxkxa')).rejects.toMatchObject({
			status: 404
		});
	});

	it('lets an admin flip one switch and answers the new view with a message', async () => {
		changeRecall.mockResolvedValue(
			status({ settings: { on: true, history: false, content: { email: true, webhook: false } } })
		);
		const result = (await change({ setting: 'email', value: 'true' }, localsAs('admin'))) as {
			recall: RecallView;
			message: string;
		};

		expect(changeRecall).toHaveBeenCalledWith({ content: { email: true } }, 'user:user-1');
		expect(result.recall.settings.content.email).toBe(true);
		expect(result.message).toBe('Remembering mail from others: on.');
	});

	it('refuses a member, and anything but a known switch and true or false', async () => {
		expect(await change({ setting: 'on', value: 'false' }, localsAs('user'))).toMatchObject({
			status: 403
		});
		const refused: Record<string, string>[] = [
			{ setting: 'search', value: 'true' },
			{ setting: 'on', value: 'yes' },
			{ setting: 'on' },
			{ setting: 'on', value: 'true', extra: 'x' }
		];
		for (const fields of refused) {
			expect(await change(fields, localsAs('admin'))).toMatchObject({ status: 400 });
		}
		expect(changeRecall).not.toHaveBeenCalled();
	});
});
