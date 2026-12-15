import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
	connectIntegration,
	createInMemoryConnectionRepository,
	createInMemoryCredentialVault,
	createProviderLoader,
	listConnections,
	reconnectIntegration,
	revokeConnection,
	testConnection,
	type IntegrationDependencies
} from '$lib/modules/integrations/server';

// Route-level checks for model keys over JSON (Q12.1): a phone-only admin connects, lists, tests, and
// revokes an `ai.generate` key. The connection lifecycle is the integrations module's own use cases
// over in-memory storage, with the real provider loader in the E2E run's settings (so the test model
// providers exist); only telling the agents is recorded. They live here, not beside the routes,
// because `architecture:check` forbids anything under src/routes from importing a `+server.ts`.

const settings = (key: string) => (key === 'APP_ENV' ? 'test' : undefined);
const realLoader = createProviderLoader(settings);
let deps: IntegrationDependencies;
let vault: ReturnType<typeof createInMemoryCredentialVault>;

vi.mock('$lib/modules/integrations/server', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/modules/integrations/server')>();
	return {
		...actual,
		createIntegrations: () => ({
			listConnections: (organizationId: string) => listConnections(deps, { organizationId }),
			connect: (input: Parameters<typeof connectIntegration>[1]) => connectIntegration(deps, input),
			reconnect: (input: Parameters<typeof reconnectIntegration>[1]) =>
				reconnectIntegration(deps, input),
			test: (input: Parameters<typeof testConnection>[1]) => testConnection(deps, input),
			revoke: (input: Parameters<typeof revokeConnection>[1]) => revokeConnection(deps, input)
		})
	};
});

const rekeyAgents = vi.fn();
vi.mock('$lib/composition/thinking', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/composition/thinking')>();
	return { ...actual, rekeyAgents: (...args: unknown[]) => rekeyAgents(...args) };
});

const providersRoute = await import('../../routes/api/integrations/model-providers/+server');
const keysRoute = await import('../../routes/api/integrations/model-keys/+server');
const keyRoute = await import('../../routes/api/integrations/model-keys/[connectionId]/+server');
const testRoute =
	await import('../../routes/api/integrations/model-keys/[connectionId]/test/+server');

beforeEach(() => {
	vault = createInMemoryCredentialVault();
	deps = {
		connections: createInMemoryConnectionRepository(),
		credentials: vault,
		// `test-models-b` refuses the key "bad", as a provider refuses a revoked key.
		loadProvider: async (id) => {
			const provider = await realLoader(id);
			if (id !== 'test-models-b') return provider;
			return {
				...provider,
				testConnection: async (context) =>
					context.credentials.apiKey === 'bad'
						? {
								ok: false,
								error: {
									code: 'authentication',
									message: 'Test models B refused this key.',
									retryable: false
								}
							}
						: provider.testConnection(context)
			};
		}
	};
	rekeyAgents.mockReset();
	rekeyAgents.mockResolvedValue(1);
});

// --- calling the routes ----------------------------------------------------------------------------

type Handler = (event: never) => Promise<Response>;
const platform = {
	env: { APP_ENV: 'test', INTEGRATION_CREDENTIAL_KEY: 'unused-here' }
} as unknown as App.Platform;

function localsAs(role: 'admin' | 'user', organizationId = 'org-a') {
	return {
		user: { id: 'user-1' },
		session: { activeOrganizationId: organizationId },
		organisationRole: async () => role
	} as unknown as App.Locals;
}

function call(
	handler: unknown,
	method: string,
	path: string,
	locals: App.Locals,
	params: Record<string, string> = {},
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

async function errorOf(response: Response) {
	return ((await response.json()) as { error: { code: string; message: string } }).error;
}

interface ModelKey {
	connectionId: string;
	provider: string;
	providerName: string;
	label: string;
	status: string;
	createdAt: string;
	updatedAt: string;
}

const keysPath = '/api/integrations/model-keys';

async function connect(
	body: unknown,
	locals = localsAs('admin')
): Promise<{ response: Response; key?: ModelKey }> {
	const response = await call(keysRoute.POST, 'POST', keysPath, locals, {}, body);
	if (response.status !== 201) return { response };
	return { response, key: ((await response.json()) as { key: ModelKey }).key };
}

async function list(locals = localsAs('user')): Promise<ModelKey[]> {
	const response = await call(keysRoute.GET, 'GET', keysPath, locals);
	expect(response.status).toBe(200);
	return ((await response.json()) as { items: ModelKey[] }).items;
}

// --- providers -----------------------------------------------------------------------------------

describe('GET /api/integrations/model-providers', () => {
	it('lists the providers of models that take a key, with the fields to ask for', async () => {
		const response = await call(
			providersRoute.GET,
			'GET',
			'/api/integrations/model-providers',
			localsAs('user')
		);
		expect(response.status).toBe(200);
		const { items } = (await response.json()) as { items: { id: string }[] };
		expect(items).toEqual(
			expect.arrayContaining([
				{ id: 'test-models-a', name: 'Test models A', fields: ['apiKey'] },
				{ id: 'test-models-b', name: 'Test models B', fields: ['apiKey'] }
			])
		);
		// Providers of something else, and those that need a browser redirect, are not here.
		expect(items.some((item) => item.id.startsWith('oauth-mock'))).toBe(false);
	});
});

// --- connecting ----------------------------------------------------------------------------------

describe('POST /api/integrations/model-keys', () => {
	it('connects a key after the provider accepts it, answering 201 without the secret', async () => {
		const { response, key } = await connect({
			provider: 'test-models-a',
			label: 'My key',
			credentials: { apiKey: 'sk-secret-value' }
		});
		expect(response.status).toBe(201);
		expect(key).toEqual({
			connectionId: expect.any(String),
			provider: 'test-models-a',
			providerName: 'Test models A',
			label: 'My key',
			status: 'active',
			createdAt: expect.any(String),
			updatedAt: expect.any(String)
		});
		expect(await list()).toEqual([key]);
		expect(JSON.stringify(await list())).not.toContain('sk-secret-value');
		expect(JSON.stringify(await list())).not.toContain('cred_');
	});

	it('names a key after its provider when it has no label', async () => {
		const { key } = await connect({ provider: 'test-models-a', credentials: { apiKey: 'k' } });
		expect(key?.label).toBe('Test models A');
	});

	it('answers 400 key_rejected when the provider refuses the key, storing nothing', async () => {
		const { response } = await connect({
			provider: 'test-models-b',
			credentials: { apiKey: 'bad' }
		});
		expect(response.status).toBe(400);
		expect(await errorOf(response)).toEqual({
			code: 'key_rejected',
			message: 'Test models B refused this key.'
		});
		expect(await list()).toEqual([]);
	});

	it('answers 400 invalid_key for a blank key, a provider of something else, or an unknown one', async () => {
		for (const body of [
			{ provider: 'test-models-a', credentials: { apiKey: '   ' } },
			{ provider: 'oauth-mock-01', credentials: { apiKey: 'k' } },
			{ provider: 'nobody', credentials: { apiKey: 'k' } }
		]) {
			const { response } = await connect(body);
			expect(response.status, JSON.stringify(body)).toBe(400);
			expect(await errorOf(response), JSON.stringify(body)).toMatchObject({ code: 'invalid_key' });
		}
		expect(await list()).toEqual([]);
	});

	it('refuses a credential field the provider does not declare, and any other field', async () => {
		for (const body of [
			{ provider: 'test-models-a', credentials: { apiKey: 'k', token: 'x' } },
			// No field at all is a shape error, not a blank key.
			{ provider: 'test-models-a', credentials: {} },
			{ provider: 'test-models-a', credentials: { apiKey: 'k' }, organizationId: 'org-b' },
			{ provider: 'test-models-a' }
		]) {
			const { response } = await connect(body);
			expect(response.status, JSON.stringify(body)).toBe(400);
			expect((await errorOf(response)).code).toBe('invalid_request');
		}
		expect(await list()).toEqual([]);
	});

	it('is for admins only', async () => {
		const { response } = await connect(
			{ provider: 'test-models-a', credentials: { apiKey: 'k' } },
			localsAs('user')
		);
		expect(response.status).toBe(403);
		expect((await errorOf(response)).code).toBe('forbidden');
		expect(await list()).toEqual([]);
	});
});

// --- listing -------------------------------------------------------------------------------------

describe('GET /api/integrations/model-keys', () => {
	it("lists only this organisation's model keys, newest first, leaving out revoked ones", async () => {
		const first = (await connect({ provider: 'test-models-a', credentials: { apiKey: 'a' } })).key!;
		await new Promise((resolve) => setTimeout(resolve, 5));
		const second = (await connect({ provider: 'test-models-b', credentials: { apiKey: 'b' } }))
			.key!;
		await connect(
			{ provider: 'test-models-a', credentials: { apiKey: 'c' } },
			localsAs('admin', 'org-b')
		);
		expect((await list()).map((key) => key.connectionId)).toEqual([
			second.connectionId,
			first.connectionId
		]);

		await call(keyRoute.DELETE, 'DELETE', `${keysPath}/${first.connectionId}`, localsAs('admin'), {
			connectionId: first.connectionId
		});
		expect((await list()).map((key) => key.connectionId)).toEqual([second.connectionId]);
	});

	it('needs a signed-in session with an organisation, and takes no query', async () => {
		const signedOut = await call(keysRoute.GET, 'GET', keysPath, {
			user: null,
			session: null
		} as unknown as App.Locals);
		expect(signedOut.status).toBe(401);
		const noOrganisation = await call(keysRoute.GET, 'GET', keysPath, {
			user: { id: 'user-1' },
			session: { activeOrganizationId: null },
			organisationRole: async () => null
		} as unknown as App.Locals);
		expect(noOrganisation.status).toBe(403);
		expect((await errorOf(noOrganisation)).code).toBe('no_organisation');
		const query = await call(keysRoute.GET, 'GET', `${keysPath}?cursor=x`, localsAs('user'));
		expect(query.status).toBe(400);
	});
});

// --- testing and revoking ------------------------------------------------------------------------

describe('a model key', () => {
	it('is tested with the provider by an admin', async () => {
		const key = (await connect({ provider: 'test-models-a', credentials: { apiKey: 'a' } })).key!;
		const path = `${keysPath}/${key.connectionId}/test`;
		const params = { connectionId: key.connectionId };

		const tested = await call(testRoute.POST, 'POST', path, localsAs('admin'), params, {});
		expect(tested.status).toBe(200);
		expect(((await tested.json()) as { key: ModelKey }).key).toMatchObject({ status: 'active' });

		const member = await call(testRoute.POST, 'POST', path, localsAs('user'), params, {});
		expect(member.status).toBe(403);
	});

	it('is revoked by an admin: the secret is destroyed, the agents drop it, and its list is forgotten', async () => {
		const key = (await connect({ provider: 'test-models-a', credentials: { apiKey: 'a' } })).key!;
		rekeyAgents.mockResolvedValue(2);
		const path = `${keysPath}/${key.connectionId}`;
		const params = { connectionId: key.connectionId };

		const member = await call(keyRoute.DELETE, 'DELETE', path, localsAs('user'), params);
		expect(member.status).toBe(403);
		expect(rekeyAgents).not.toHaveBeenCalled();

		const revoked = await call(keyRoute.DELETE, 'DELETE', path, localsAs('admin'), params);
		expect(revoked.status).toBe(200);
		expect(await revoked.json()).toEqual({
			key: { ...key, status: 'revoked', updatedAt: expect.any(String) },
			agents: 2
		});
		// `rekeyAgents` is the web Integrations page's path: every agent on the key drops its seal,
		// and the key's kept model list is forgotten.
		expect(rekeyAgents).toHaveBeenCalledWith(platform!.env, 'org-a', key.connectionId, 'revoked');
		const [row] = await deps.connections.listByOrganisation('org-a');
		await expect(vault.resolve(row!.credentialRef)).rejects.toThrow();

		// Again: the same answer, and the agents are told again.
		const again = await call(keyRoute.DELETE, 'DELETE', path, localsAs('admin'), params);
		expect(again.status).toBe(200);
		expect(rekeyAgents).toHaveBeenCalledTimes(2);
	});

	it('answers 503 agents_unreachable when an agent could not be told, so the admin repeats it', async () => {
		const key = (await connect({ provider: 'test-models-a', credentials: { apiKey: 'a' } })).key!;
		rekeyAgents.mockRejectedValue(new Error('ledger down'));
		const response = await call(
			keyRoute.DELETE,
			'DELETE',
			`${keysPath}/${key.connectionId}`,
			localsAs('admin'),
			{ connectionId: key.connectionId }
		);
		expect(response.status).toBe(503);
		expect(await errorOf(response)).toEqual({
			code: 'agents_unreachable',
			message:
				'Revoked Test models A, but some agents could not be told and may still use it. Revoke it again to finish.'
		});
	});

	it("is not found when it is another organisation's, unknown, or not a model key", async () => {
		const other = (
			await connect(
				{ provider: 'test-models-a', credentials: { apiKey: 'a' } },
				localsAs('admin', 'org-b')
			)
		).key!;
		await deps.connections.save({
			id: 'conn-data',
			organizationId: 'org-a',
			providerId: 'oauth-mock-01',
			externalAccountId: null,
			displayName: 'Data',
			authMode: 'oauth2',
			credentialRef: 'cred_x',
			grantedScopes: [],
			status: 'active',
			expiresAt: null,
			refreshAfter: null,
			createdBy: 'user-1',
			createdAt: new Date().toISOString(),
			updatedAt: new Date().toISOString()
		});
		for (const connectionId of [other.connectionId, 'nobody', 'conn-data']) {
			const response = await call(
				keyRoute.DELETE,
				'DELETE',
				`${keysPath}/${connectionId}`,
				localsAs('admin'),
				{ connectionId }
			);
			expect(response.status, connectionId).toBe(404);
			expect((await errorOf(response)).code).toBe('not_found');
		}
		expect(rekeyAgents).not.toHaveBeenCalled();
		expect((await list(localsAs('user', 'org-b')))[0]?.status).toBe('active');
	});
});
