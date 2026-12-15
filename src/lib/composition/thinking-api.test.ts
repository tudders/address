import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ListedModel } from '$lib/modules/integrations/server';
import {
	createInMemoryThinking,
	type KeyCatalogue,
	type ModelConnections
} from '$lib/modules/thinking/server';

// Route-level checks for the thinking API's model picker contract (models stage 1, for the Expo
// app): every field the web picker shows is on each model, the provider's raw entry is not; an admin
// refreshes the list through JSON; and `connectionId` on PUT chooses, removes, or keeps the key. They
// live here, not beside the routes, because `architecture:check` forbids anything under src/routes
// from importing a `+server.ts`. Thinking is the in-memory one, its key's list read through a fake
// `models.list`, as the KV catalogue reads it.

const agentId = '01m9dg51rbfpnpkgmptc3wxkxv';

vi.mock('$lib/modules/agents/server', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/modules/agents/server')>();
	return {
		...actual,
		createAgents: () => ({
			find: async (organizationId: string, id: string) =>
				organizationId === 'org-a' && id === agentId
					? { agentId, name: 'Scout', jurisdiction: 'nz' }
					: null
		})
	};
});

let thinking: ReturnType<typeof createInMemoryThinking>;
vi.mock('$lib/composition/thinking', () => ({ thinkingFor: () => thinking }));

const settingsRoute = await import('../../routes/api/thinking/agents/[agent]/settings/+server');
const refreshRoute =
	await import('../../routes/api/thinking/agents/[agent]/models/refresh/+server');

// --- a provider's list, as `models.list` answers it ------------------------------------------------

const haiku: ListedModel = {
	id: 'anthropic/claude-haiku-5.5',
	version: 'anthropic/claude-haiku-5.5-20261001',
	name: 'Claude Haiku 5.5',
	maker: 'anthropic',
	description: 'Fast and cheap.',
	released: '2026-10-01',
	retires: '2027-10-01',
	knowledgeCutoff: '2026-06-01',
	openWeights: false,
	limits: { contextWindow: 1_000_000, maxOutputTokens: 128_000, perRequest: { images: 20 } },
	modalities: { input: ['text', 'image'], output: ['text'] },
	tools: { supported: true, forced: true, parallel: true, strict: false },
	search: { supported: true, options: true },
	reasoning: {
		supported: true,
		mandatory: true,
		efforts: ['low', 'medium', 'high'],
		defaultEffort: 'medium',
		returnsText: true
	},
	structure: { schema: true, json: true },
	sampling: ['temperature', 'stop'],
	prices: {
		input: 0.1,
		output: 0.5,
		cachedInput: 0.01,
		cacheWrite: 0.125,
		perSearchUsd: 0.01,
		perRequestUsd: 0.002
	},
	moderated: true,
	evidence: [
		{
			source: 'Artificial Analysis',
			name: 'Intelligence index',
			value: 41,
			general: true
		},
		{ source: 'Design Arena', name: 'elo', value: 1210, rank: 4, category: 'website' }
	],
	source: { raw: 'the provider entry, which never leaves the server' }
};

const ember: ListedModel = {
	id: 'meta/muse-ember',
	name: 'Muse Ember',
	maker: 'meta',
	limits: { contextWindow: 200_000 },
	modalities: { input: ['text'], output: ['text'] },
	tools: { supported: true },
	search: { supported: true },
	reasoning: { supported: false },
	structure: { schema: true, json: true },
	sampling: [],
	prices: { input: 0.2, output: 0.6 },
	evidence: [],
	source: {}
};

/** What each connection's provider answers `models.list` with; a string is a failure. */
const lists = new Map<string, readonly ListedModel[] | 'fail'>();
const sealedFor = (connectionId: string) => `sealed:${connectionId}`;

const connections: ModelConnections = {
	converse: async () => ({
		ok: false,
		error: { code: 'unavailable', message: 'Not in these tests.', retryable: false }
	}),
	listModels: async ({ sealed }) => {
		const listed = lists.get(sealed.slice('sealed:'.length));
		if (!listed || listed === 'fail') {
			return {
				ok: false,
				error: { code: 'unavailable', message: 'The list is down.', retryable: true }
			};
		}
		return { ok: true, value: { models: listed }, provider: 'test-models-a' };
	}
};

/** Two active model keys in org-a. */
const keys: KeyCatalogue = {
	list: async (organizationId) =>
		organizationId === 'org-a'
			? [
					{ connectionId: 'conn-a', label: 'Models A' },
					{ connectionId: 'conn-b', label: 'Models B' }
				]
			: [],
	seal: async (organizationId, connectionId) =>
		organizationId === 'org-a' && ['conn-a', 'conn-b'].includes(connectionId)
			? {
					connectionId,
					label: connectionId === 'conn-a' ? 'Models A' : 'Models B',
					sealed: sealedFor(connectionId)
				}
			: null
};

beforeEach(() => {
	lists.clear();
	lists.set('conn-a', [haiku, ember]);
	lists.set('conn-b', [ember]);
	thinking = createInMemoryThinking({ rehearsal: false, connections, keys });
});

// --- calling the routes ----------------------------------------------------------------------------

type Handler = (event: never) => Promise<Response>;
const platform = { env: { APP_ENV: 'production' } } as unknown as App.Platform;

function localsAs(role: 'admin' | 'user') {
	return {
		user: { id: 'user-1' },
		session: { activeOrganizationId: 'org-a' },
		organisationRole: async () => role
	} as unknown as App.Locals;
}

function call(
	handler: unknown,
	method: string,
	path: string,
	locals: App.Locals,
	body?: unknown,
	contentType = 'application/json'
) {
	const request = new Request(`https://address.example${path}`, {
		method,
		headers: body === undefined ? {} : { 'content-type': contentType },
		body: body === undefined ? undefined : JSON.stringify(body)
	});
	return (handler as Handler)({
		request,
		url: new URL(request.url),
		locals,
		platform,
		params: { agent: path.split('/')[4] }
	} as never);
}

const settingsPath = `/api/thinking/agents/${agentId}/settings`;
const refreshPath = `/api/thinking/agents/${agentId}/models/refresh`;

async function errorOf(response: Response) {
	return ((await response.json()) as { error: { code: string; message: string } }).error;
}

const put = (locals: App.Locals, body: unknown) =>
	call(settingsRoute.PUT, 'PUT', settingsPath, locals, body);
const chooseKey = (connectionId: string | null) =>
	put(localsAs('admin'), { dailyBudgetMicroUsd: 1_000_000, routes: [], connectionId });

async function settings(locals = localsAs('user')) {
	const response = await call(settingsRoute.GET, 'GET', settingsPath, locals);
	expect(response.status).toBe(200);
	return (await response.json()) as Record<string, unknown> & {
		models: Record<string, unknown>[];
		keys: unknown[];
		keyConnected: boolean;
		settings: { key: unknown; version: number };
		list: { provider: string; stale: boolean } | null;
	};
}

// --- the model picker's fields -------------------------------------------------------------------

describe("an agent's settings, for a native model picker", () => {
	it('carry every field the web picker shows on each model, in micro-USD', async () => {
		expect((await chooseKey('conn-a')).status).toBe(200);
		const view = await settings();
		const model = view.models.find((entry) => entry.id === haiku.id);
		expect(model).toEqual({
			id: haiku.id,
			version: haiku.version,
			name: 'Claude Haiku 5.5',
			maker: 'anthropic',
			description: 'Fast and cheap.',
			released: '2026-10-01',
			retires: '2027-10-01',
			knowledgeCutoff: '2026-06-01',
			openWeights: false,
			moderated: true,
			contextWindow: 1_000_000,
			maxOutputTokens: 128_000,
			perRequestLimits: { images: 20 },
			capabilities: ['tools', 'search', 'vision', 'reasoning', 'structured-output'],
			tier: 'economy',
			free: false,
			modalities: { input: ['text', 'image'], output: ['text'] },
			tools: { supported: true, forced: true, parallel: true, strict: false },
			search: { supported: true, options: true },
			reasoning: {
				supported: true,
				mandatory: true,
				efforts: ['low', 'medium', 'high'],
				defaultEffort: 'medium',
				returnsText: true
			},
			structure: { schema: true, json: true },
			sampling: ['temperature', 'stop'],
			pricing: { input: 100_000, output: 500_000, cachedInput: 10_000, cacheWrite: 125_000 },
			otherPrices: { perSearch: 10_000, perRequest: 2_000 },
			evidence: [
				{ source: 'Artificial Analysis', name: 'Intelligence index', value: 41, general: true },
				{ source: 'Design Arena', name: 'elo', value: 1210, rank: 4, category: 'website' }
			]
		});
	});

	it("leaves out what the provider does not say, and never sends the provider's own entry", async () => {
		await chooseKey('conn-a');
		const view = await settings();
		const model = view.models.find((entry) => entry.id === ember.id)!;
		for (const absent of ['version', 'description', 'retires', 'knowledgeCutoff', 'moderated']) {
			expect(model).not.toHaveProperty(absent);
		}
		expect(model.reasoning).toEqual({ supported: false });
		expect(model.otherPrices).toEqual({});
		// The context window, when the provider gives no largest answer.
		expect(model.maxOutputTokens).toBe(200_000);
		const wire = JSON.stringify(view);
		expect(wire).not.toContain('the provider entry');
		expect(wire).not.toContain('"source":{');
		expect(wire).not.toContain('sealed');
		expect(wire).not.toContain('org-a');
	});
});

// --- refreshing the list --------------------------------------------------------------------------

describe('POST /models/refresh', () => {
	it("re-reads the key's list now and answers with the settings it gives", async () => {
		await chooseKey('conn-a');
		lists.set('conn-a', [ember]);
		// Still the kept list until it is refreshed.
		expect((await settings()).models.map((model) => model.id)).toEqual([haiku.id, ember.id]);

		const response = await call(refreshRoute.POST, 'POST', refreshPath, localsAs('admin'), {});
		expect(response.status).toBe(200);
		const view = (await response.json()) as Awaited<ReturnType<typeof settings>>;
		expect(view.models.map((model) => model.id)).toEqual([ember.id]);
		expect(view.list).toMatchObject({ provider: 'test-models-a', stale: false });
		expect(view.canChange).toBe(true);
	});

	it("answers 503 models_unlisted when the provider's list can't be read, keeping the kept list", async () => {
		await chooseKey('conn-a');
		lists.set('conn-a', 'fail');
		const response = await call(refreshRoute.POST, 'POST', refreshPath, localsAs('admin'), {});
		expect(response.status).toBe(503);
		expect(await errorOf(response)).toEqual({
			code: 'models_unlisted',
			message: "The model provider's list could not be read just now."
		});
		// The kept copy is still within its six hours, so it reads as it did.
		const view = await settings();
		expect(view.models.map((model) => model.id)).toEqual([haiku.id, ember.id]);
	});

	it('answers 409 no_key for an agent with no key', async () => {
		const response = await call(refreshRoute.POST, 'POST', refreshPath, localsAs('admin'), {});
		expect(response.status).toBe(409);
		expect((await errorOf(response)).code).toBe('no_key');
	});

	it('is for admins only: a member is 403 forbidden, and nothing is read', async () => {
		await chooseKey('conn-a');
		lists.set('conn-a', [ember]);
		const response = await call(refreshRoute.POST, 'POST', refreshPath, localsAs('user'), {});
		expect(response.status).toBe(403);
		expect((await errorOf(response)).code).toBe('forbidden');
		expect((await settings()).models).toHaveLength(2);
	});

	it('takes exactly {} as JSON: a field is 400, another type 415, another agent 404', async () => {
		const field = await call(refreshRoute.POST, 'POST', refreshPath, localsAs('admin'), {
			force: true
		});
		expect(field.status).toBe(400);
		expect((await errorOf(field)).code).toBe('invalid_request');

		const form = await call(
			refreshRoute.POST,
			'POST',
			refreshPath,
			localsAs('admin'),
			{},
			'text/plain'
		);
		expect(form.status).toBe(415);

		const other = await call(
			refreshRoute.POST,
			'POST',
			'/api/thinking/agents/01m9dg51rbfpnpkgmptc3wxkxx/models/refresh',
			localsAs('admin'),
			{}
		);
		expect(other.status).toBe(404);
		expect((await errorOf(other)).code).toBe('not_found');
	});

	it('needs a session with an organisation', async () => {
		const signedOut = await call(
			refreshRoute.POST,
			'POST',
			refreshPath,
			{ user: null, session: null } as unknown as App.Locals,
			{}
		);
		expect(signedOut.status).toBe(401);
		expect((await errorOf(signedOut)).code).toBe('unauthenticated');
	});
});

// --- choosing the key -----------------------------------------------------------------------------

describe('PUT /settings with connectionId', () => {
	it('chooses a key, keeps it when absent, and removes it with null', async () => {
		const chosen = await chooseKey('conn-a');
		expect(chosen.status).toBe(200);
		const view = (await chosen.json()) as Awaited<ReturnType<typeof settings>>;
		expect(view.keyConnected).toBe(true);
		expect(view.settings.key).toEqual({ connectionId: 'conn-a', label: 'Models A' });
		expect(view.models).toHaveLength(2);

		// Absent: the budget changes, the key stays.
		const kept = await put(localsAs('admin'), { dailyBudgetMicroUsd: 2_000_000, routes: [] });
		expect(kept.status).toBe(200);
		expect(((await kept.json()) as typeof view).settings.key).toEqual({
			connectionId: 'conn-a',
			label: 'Models A'
		});

		// Another key: its own list.
		const switched = (await (await chooseKey('conn-b')).json()) as typeof view;
		expect(switched.models.map((model) => model.id)).toEqual([ember.id]);

		const removed = (await (await chooseKey(null)).json()) as typeof view;
		expect(removed.keyConnected).toBe(false);
		expect(removed.settings.key).toBeNull();
		expect(removed.list).toBeNull();
	});

	it('refuses a key that is not an active model connection here with 400 invalid_settings', async () => {
		const response = await chooseKey('conn-unknown');
		expect(response.status).toBe(400);
		expect(await errorOf(response)).toEqual({
			code: 'invalid_settings',
			message: 'That key is not an active connection here.'
		});
		expect((await settings()).keyConnected).toBe(false);
	});

	it('refuses routes the chosen key does not offer, and saves nothing', async () => {
		await chooseKey('conn-a');
		const response = await put(localsAs('admin'), {
			dailyBudgetMicroUsd: 1_000_000,
			routes: [{ task: 'reply', models: [haiku.id] }],
			connectionId: 'conn-b'
		});
		expect(response.status).toBe(400);
		expect(await errorOf(response)).toMatchObject({ code: 'invalid_settings' });
		expect((await settings()).settings.key).toEqual({
			connectionId: 'conn-a',
			label: 'Models A'
		});
	});

	it('is for admins only, and a connectionId of the wrong type is 400 invalid_request', async () => {
		const member = await put(localsAs('user'), {
			dailyBudgetMicroUsd: 1_000_000,
			routes: [],
			connectionId: 'conn-a'
		});
		expect(member.status).toBe(403);
		expect((await settings()).keyConnected).toBe(false);

		const wrong = await put(localsAs('admin'), {
			dailyBudgetMicroUsd: 1_000_000,
			routes: [],
			connectionId: 7
		});
		expect(wrong.status).toBe(400);
		expect((await errorOf(wrong)).code).toBe('invalid_request');
	});
});

describe('usage on the wire', () => {
	it("shows each thought's model calls, so a turn's loop reads as one thought of k calls", async () => {
		const { usageView } = await import('./thinking-api');
		const record = {
			id: 'u1',
			at: new Date('2026-12-15T10:00:00Z'),
			agent: 'scout',
			task: 'plan',
			model: 'lab/model',
			tokens: { inputTokens: 10, outputTokens: 2, cachedInputTokens: 0, cacheWriteTokens: 0 },
			costMicroUsd: 3,
			costSource: 'reported',
			calls: 2,
			latencyMs: 40,
			causeId: 'm1',
			outcome: 'answered',
			refusal: null
		};
		const view = usageView({
			report: {
				today: '2026-12-15',
				days: 7,
				from: '2026-12-09',
				totals: {},
				byDay: [],
				byModel: []
			},
			budget: {},
			recent: [record]
		} as unknown as Parameters<typeof usageView>[0]);
		expect(view.recent[0]).toMatchObject({ calls: 2, outcome: 'answered' });
	});
});
