import { beforeEach, describe, expect, it, vi } from 'vitest';

// Route-level checks for `POST /api/session/bootstrap` (Q6): a native client that never loads `/app`
// gets the same answer the app layout gives a browser, from the same `ensureActiveOrganisation`:
// already active, made active in an organisation they belong to, sent to the invitation they were
// sent, or given an organisation of their own. Better Auth is a fake recording what was asked of it;
// the pending-invitation lookup is a fake too (it reads D1). They live here, not beside the route,
// because `architecture:check` forbids anything under src/routes from importing a `+server.ts`.

let invitationFor: (email: string) => Promise<string | null>;
vi.mock('$lib/modules/auth/server', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/modules/auth/server')>();
	return {
		...actual,
		createPendingInvitationLookup: () => ({ firstFor: (email: string) => invitationFor(email) })
	};
});

const route = await import('../../routes/api/session/bootstrap/+server');

interface FakeAuth {
	memberships: { id: string }[];
	created: { name: string; slug: string; userId: string }[];
	activated: string[];
	createFails: boolean;
}

let auth: FakeAuth;

beforeEach(() => {
	auth = { memberships: [], created: [], activated: [], createFails: false };
	invitationFor = async () => null;
});

function localsFor(activeOrganizationId: string | null, signedIn = true) {
	return {
		user: signedIn ? { id: 'user-1', name: null, email: 'ana@example.com' } : null,
		session: signedIn ? { activeOrganizationId } : null,
		organisationRole: async () => null,
		auth: {
			api: {
				listOrganizations: async () => auth.memberships,
				setActiveOrganization: async ({ body }: { body: { organizationId: string } }) => {
					auth.activated.push(body.organizationId);
					return {};
				},
				createOrganization: async ({
					body
				}: {
					body: { name: string; slug: string; userId: string };
				}) => {
					if (auth.createFails) return null;
					auth.created.push(body);
					return { id: 'org-new' };
				}
			}
		}
	} as unknown as App.Locals;
}

type Handler = (event: never) => Promise<Response>;
const platform = { env: { DB: {} } } as unknown as App.Platform;

function bootstrap(locals: App.Locals, body: unknown = {}, contentType = 'application/json') {
	const request = new Request('https://address.example/api/session/bootstrap', {
		method: 'POST',
		headers: { 'content-type': contentType },
		body: JSON.stringify(body)
	});
	return (route.POST as unknown as Handler)({
		request,
		url: new URL(request.url),
		locals,
		platform,
		params: {}
	} as never);
}

describe('POST /api/session/bootstrap', () => {
	it('answers active with the organisation a session already has, asking nothing', async () => {
		const response = await bootstrap(localsFor('org-a'));
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ status: 'active', organizationId: 'org-a' });
		expect(auth.activated).toEqual([]);
		expect(auth.created).toEqual([]);
	});

	it('makes the first organisation a member belongs to active', async () => {
		auth.memberships = [{ id: 'org-b' }, { id: 'org-c' }];
		const response = await bootstrap(localsFor(null));
		expect(await response.json()).toEqual({ status: 'active', organizationId: 'org-b' });
		expect(auth.activated).toEqual(['org-b']);
		expect(auth.created).toEqual([]);
	});

	it('sends someone with a pending invitation to it, and never makes them an organisation', async () => {
		invitationFor = async (email) => (email === 'ana@example.com' ? 'inv-1' : null);
		const response = await bootstrap(localsFor(null));
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ status: 'invited', invitationId: 'inv-1' });
		expect(auth.created).toEqual([]);
		expect(auth.activated).toEqual([]);
	});

	it('gives a brand new person an organisation of their own, and makes it active', async () => {
		const response = await bootstrap(localsFor(null));
		expect(await response.json()).toEqual({ status: 'active', organizationId: 'org-new' });
		expect(auth.created).toEqual([
			expect.objectContaining({ name: "ana's organisation", userId: 'user-1' })
		]);
		expect(auth.activated).toEqual(['org-new']);
	});

	it('answers unresolved when no organisation could be made', async () => {
		auth.createFails = true;
		const response = await bootstrap(localsFor(null));
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ status: 'unresolved' });
	});

	it('creates nothing when the invitation lookup fails, answering 500 to retry', async () => {
		invitationFor = async () => {
			throw new Error('D1 down');
		};
		const response = await bootstrap(localsFor(null));
		expect(response.status).toBe(500);
		expect(auth.created).toEqual([]);
	});

	it('needs a session, takes exactly {} as JSON, and refuses any field', async () => {
		const signedOut = await bootstrap(localsFor(null, false));
		expect(signedOut.status).toBe(401);
		expect(((await signedOut.json()) as { error: { code: string } }).error.code).toBe(
			'unauthenticated'
		);

		const form = await bootstrap(localsFor(null), {}, 'text/plain');
		expect(form.status).toBe(415);

		const field = await bootstrap(localsFor(null), { organizationId: 'org-x' });
		expect(field.status).toBe(400);
		expect(((await field.json()) as { error: { code: string } }).error.code).toBe(
			'invalid_request'
		);
		expect(auth.created).toEqual([]);
		expect(auth.activated).toEqual([]);
	});
});
