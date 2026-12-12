import { beforeEach, describe, expect, it, vi } from 'vitest';

// Route-level checks for the places JSON API. They live here, not beside the routes, because
// `architecture:check` forbids anything under src/routes from importing a `+server.ts`.

const create = vi.fn();
const startThread = vi.fn();
const reply = vi.fn();

vi.mock('$lib/modules/places/server', async () => {
	const errors = await import('$lib/modules/places/domain/errors');
	const result = await import('$lib/modules/places/application/result');
	return {
		...errors,
		statusOf: result.statusOf,
		createPlaces: () => ({
			create,
			open: async () => ({ ok: true, value: { startThread, reply } })
		})
	};
});

vi.mock('./actor', () => ({
	resolveActor: async () => ({
		ok: true,
		viewer: { organizationId: 'org-a', actor: 'user:user-1' }
	})
}));

const createRoute = await import('../../routes/api/places/+server');
const threadsRoute = await import('../../routes/api/places/[place]/threads/+server');
const postsRoute = await import('../../routes/api/places/[place]/threads/[threadId]/posts/+server');

const platform = { env: {} } as App.Platform;
const locals = {
	user: { id: 'user-1' },
	session: { activeOrganizationId: 'org-a' }
} as unknown as App.Locals;

function post(body: unknown, contentType = 'application/json') {
	return new Request('https://address.example/api/places', {
		method: 'POST',
		headers: { 'content-type': contentType },
		body: typeof body === 'string' ? body : JSON.stringify(body)
	});
}

// The handlers only read these fields; the cast stands in for the rest of a RequestEvent.
type Handler = (event: never) => Promise<Response>;
function call(handler: unknown, request: Request, params: Record<string, string> = {}) {
	return (handler as Handler)({ request, locals, platform, params } as never);
}

async function errorOf(response: Response) {
	return ((await response.json()) as { error: { code: string } }).error.code;
}

beforeEach(() => {
	create.mockReset();
	startThread.mockReset();
	reply.mockReset();
	create.mockResolvedValue({ ok: true, value: { listing: { place: 'garden-club' }, receipt: {} } });
	startThread.mockResolvedValue({ ok: true, value: { thread: {}, post: {} } });
	reply.mockResolvedValue({ ok: true, value: { post: {} } });
});

describe('creating a place over HTTP', () => {
	it('takes the owner and actor from the session, never the body', async () => {
		const response = await call(
			createRoute.POST,
			post({ slug: 'garden-club', title: 'Garden club', visibility: 'public' })
		);

		expect(response.status).toBe(201);
		expect(create).toHaveBeenCalledWith({
			slug: 'garden-club',
			title: 'Garden club',
			description: undefined,
			visibility: 'public',
			organizationId: 'org-a',
			actor: 'user:user-1'
		});
	});

	it.each([{ organizationId: 'other-org' }, { actor: 'user:someone-else' }, { placeId: 'x' }])(
		'refuses a body carrying %j with 400 and creates nothing',
		async (extra) => {
			const response = await call(
				createRoute.POST,
				post({ slug: 'garden-club', title: 'Garden club', ...extra })
			);

			expect(response.status).toBe(400);
			expect(await errorOf(response)).toBe('invalid_request');
			expect(create).not.toHaveBeenCalled();
		}
	);

	it('takes a place with no label, reached by its id', async () => {
		const response = await call(createRoute.POST, post({ title: 'Notes' }));

		expect(response.status).toBe(201);
		expect(create).toHaveBeenCalledWith(
			expect.objectContaining({ slug: undefined, title: 'Notes' })
		);
	});

	it('refuses a body that is not JSON', async () => {
		expect((await call(createRoute.POST, post('slug=garden-club', 'text/plain'))).status).toBe(415);
		expect((await call(createRoute.POST, post('{not json'))).status).toBe(400);
	});
});

describe('posting over HTTP', () => {
	it('refuses an author smuggled into a thread or a reply', async () => {
		const thread = await call(
			threadsRoute.POST,
			post({ title: 'Hi', body: 'Hello', author: 'agent:someone' }),
			{ place: 'garden-club' }
		);
		const answer = await call(postsRoute.POST, post({ body: 'Hello', author: 'agent:someone' }), {
			place: 'garden-club',
			threadId: 't-1'
		});

		expect([thread.status, answer.status]).toEqual([400, 400]);
		expect(startThread).not.toHaveBeenCalled();
		expect(reply).not.toHaveBeenCalled();
	});

	it('passes only the draft fields to the place', async () => {
		await call(threadsRoute.POST, post({ title: 'Hi', body: 'Hello' }), { place: 'garden-club' });
		await call(postsRoute.POST, post({ body: 'Yes', replyTo: 'p-1' }), {
			place: 'garden-club',
			threadId: 't-1'
		});

		expect(startThread).toHaveBeenCalledWith({ title: 'Hi', body: 'Hello' });
		expect(reply).toHaveBeenCalledWith('t-1', { body: 'Yes', replyTo: 'p-1' });
	});
});
