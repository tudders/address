import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AgentListing, HomeOwner } from '../../domain/agent';
import { AgentNotFoundError, InvalidCursorError } from '../../domain/errors';
import type { LiveViewer } from '../../domain/live';
import { createAgentHomes, createTurnHomes } from './agent-homes';
import { liveRefusal } from './live-sockets';

// The adapter's part of "the home owns itself": turning the home's refusals into not found, and
// adopting a home born before stage 4 from its listing, once, before asking again.

function fakeHome(state: { owner: HomeOwner | 'unowned' | null }) {
	const calls: string[] = [];
	const refusal = (organizationId: string) => {
		if (state.owner === null) return 'not_found' as const;
		if (state.owner === 'unowned') return 'unowned' as const;
		return state.owner.organizationId === organizationId ? null : ('not_found' as const);
	};
	return {
		calls,
		stub: {
			async profile(organizationId: string) {
				calls.push(`profile:${organizationId}`);
				return refusal(organizationId) ?? { agentId: 'agent-1', name: 'Scout' };
			},
			async adopt(owner: HomeOwner) {
				calls.push(`adopt:${owner.organizationId}`);
				if (state.owner === 'unowned') state.owner = owner;
				return null;
			},
			async receiveHook() {
				return { ok: false, reason: 'hook_not_found' } as const;
			},
			async admit() {
				calls.push('admit');
				if (state.owner === null) return null;
				if (state.owner === 'unowned') return 'unowned' as const;
				return { ok: false, reason: 'revoked' } as const;
			}
		}
	};
}

function homes(state: { owner: HomeOwner | 'unowned' | null }, listing: AgentListing | null) {
	const home = fakeHome(state);
	const lookups: string[] = [];
	const namespace = {
		idFromName: (name: string) => name,
		get: () => home.stub,
		jurisdiction: () => namespace
	} as unknown as Env['AGENT_HOME'];
	const adapter = createAgentHomes(namespace, {
		async ownerOf(agentId) {
			lookups.push(agentId);
			return listing;
		}
	});
	return { adapter, calls: home.calls, lookups };
}

const key = { agentId: 'agent-1', organizationId: 'org-a' };
const owner: HomeOwner = { organizationId: 'org-a', bornBy: 'user:alice', jurisdiction: null };
const listing: AgentListing = {
	agentId: 'agent-1',
	address: 'agent:agent-1',
	name: 'Scout',
	purpose: 'P',
	organizationId: 'org-a',
	bornByUserId: 'alice',
	jurisdiction: null,
	bornAt: new Date(0)
};

describe('agent homes adapter', () => {
	it('answers an owned home with one call and no directory read', async () => {
		const { adapter, calls, lookups } = homes({ owner }, listing);
		expect(await adapter.profile(key)).toMatchObject({ name: 'Scout' });
		expect(calls).toEqual(['profile:org-a']);
		expect(lookups).toEqual([]);
	});

	it("turns another organisation's call and a never-born home into not found", async () => {
		await expect(
			homes({ owner }, listing).adapter.profile({ ...key, organizationId: 'org-b' })
		).rejects.toBeInstanceOf(AgentNotFoundError);
		await expect(homes({ owner: null }, null).adapter.profile(key)).rejects.toBeInstanceOf(
			AgentNotFoundError
		);
	});

	it('answers a delivery to an unborn agent with hook_not_found, never a throw', async () => {
		const delivery = { scheme: 'legacy' as const, signature: 'aa', body: '{}' };
		expect(
			await homes({ owner: null }, null).adapter.receiveHook('agent-1', {
				hookId: null,
				delivery,
				at: new Date(0)
			})
		).toEqual({ ok: false, reason: 'hook_not_found' });
	});

	it('adopts a pre-stage-4 home before admitting mail, and answers null for an unborn one', async () => {
		const seen = {
			author: 'person:a@example.com',
			externalId: '<m@example.com>',
			sender: 'a@example.com',
			authenticated: true,
			at: new Date(0)
		};
		const state = { owner: 'unowned' as HomeOwner | 'unowned' | null };
		const { adapter, calls } = homes(state, listing);
		expect(await adapter.admit('agent-1', 'addr-1', seen)).toEqual({
			ok: false,
			reason: 'revoked'
		});
		expect(calls).toEqual(['admit', 'adopt:org-a', 'admit']);
		expect(await homes({ owner: null }, null).adapter.admit('agent-1', 'addr-1', seen)).toBeNull();
	});

	it('adopts a pre-stage-4 home from its listing once, then answers', async () => {
		const state = { owner: 'unowned' as HomeOwner | 'unowned' | null };
		const { adapter, calls, lookups } = homes(state, listing);

		expect(await adapter.profile(key)).toMatchObject({ name: 'Scout' });
		expect(calls).toEqual(['profile:org-a', 'adopt:org-a', 'profile:org-a']);
		expect(state.owner).toEqual(owner);

		await adapter.profile(key);
		expect(lookups).toEqual(['agent-1']);
	});

	it("adopts with the listing's owner, so another organisation still gets not found", async () => {
		const state = { owner: 'unowned' as HomeOwner | 'unowned' | null };
		const { adapter } = homes(state, listing);
		await expect(adapter.profile({ ...key, organizationId: 'org-b' })).rejects.toBeInstanceOf(
			AgentNotFoundError
		);
		expect(state.owner).toEqual(owner);
	});
});

// Agents stage 8: the chat reads that refuse a bad cursor, the page's one first read, the WebSocket
// upgrade handed to the home, and the two internal calls that reach its sockets.

/** A namespace whose every home is `stub`. */
function namespaceOf(stub: object, listed: AgentListing | null = listing) {
	const namespace = {
		idFromName: (name: string) => name,
		get: () => stub,
		jurisdiction: () => namespace
	} as unknown as Env['AGENT_HOME'];
	const lookups: string[] = [];
	const adapter = createAgentHomes(namespace, {
		async ownerOf(agentId) {
			lookups.push(agentId);
			return listed;
		}
	});
	return { adapter, namespace, lookups };
}

describe('chat cursors through the adapter', () => {
	const page = { items: [], next: null };
	const latest = { items: [], older: null, head: 'head' };
	const stub = {
		calls: [] as unknown[][],
		async messages(organizationId: string, after: string | null, limit: number) {
			this.calls.push(['messages', organizationId, after, limit]);
			return after === 'bad' ? ('invalid_cursor' as const) : page;
		},
		async latest(organizationId: string, before: string | null, limit: number) {
			this.calls.push(['latest', organizationId, before, limit]);
			if (organizationId !== 'org-a') return 'not_found' as const;
			return before === 'bad' ? ('invalid_cursor' as const) : latest;
		},
		async opening(organizationId: string) {
			this.calls.push(['opening', organizationId]);
			return organizationId === 'org-a' ? { profile: { name: 'Scout' } } : ('not_found' as const);
		}
	};

	it("turns the home's `invalid_cursor` into the domain's error, for the feed and the history", async () => {
		const { adapter } = namespaceOf(stub);
		expect(await adapter.messages(key, null, 50)).toEqual(page);
		expect(await adapter.latest(key, null, 50)).toEqual(latest);
		await expect(adapter.messages(key, 'bad', 50)).rejects.toBeInstanceOf(InvalidCursorError);
		await expect(adapter.latest(key, 'bad', 50)).rejects.toBeInstanceOf(InvalidCursorError);
		expect(stub.calls.at(-1)).toEqual(['latest', 'org-a', 'bad', 50]);
	});

	it("answers the page's first read in one call, and not found for another organisation", async () => {
		stub.calls.length = 0;
		const { adapter } = namespaceOf(stub);
		expect(await adapter.opening(key)).toEqual({ profile: { name: 'Scout' } });
		expect(stub.calls).toEqual([['opening', 'org-a']]);
		await expect(adapter.opening({ ...key, organizationId: 'org-b' })).rejects.toBeInstanceOf(
			AgentNotFoundError
		);
		await expect(
			adapter.latest({ ...key, organizationId: 'org-b' }, null, 50)
		).rejects.toBeInstanceOf(AgentNotFoundError);
	});
});

describe('the live upgrade through the adapter', () => {
	const viewer: Omit<LiveViewer, 'organizationId'> = {
		viewer: 'user:sam',
		until: 1_800_000_000_000,
		after: 'bTEuYWdlbnQ'
	};
	const upgrade = () =>
		new Request('https://app.example/api/agents/agent-1/live?after=bTEuYWdlbnQ', {
			headers: {
				upgrade: 'websocket',
				'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
				'sec-websocket-version': '13',
				cookie: 'session=secret'
			}
		});

	/** A home whose `fetch` answers each upgrade with the next of `answers`. */
	function upgrading(answers: (() => unknown)[]) {
		const requests: Request[] = [];
		const stub = {
			adopted: [] as HomeOwner[],
			async fetch(request: Request) {
				requests.push(request);
				return answers[Math.min(requests.length, answers.length) - 1]();
			},
			async adopt(owned: HomeOwner) {
				this.adopted.push(owned);
				return null;
			}
		};
		return { stub, requests };
	}

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("hands the home the client's upgrade and the viewer the route checked, and nothing else", async () => {
		const { stub, requests } = upgrading([() => liveRefusal(404, 'not_found')]);
		await namespaceOf(stub).adapter.live(key, viewer, upgrade());

		expect(requests).toHaveLength(1);
		const [sent] = requests;
		expect(sent.url).toBe('https://agent-home/live');
		expect(sent.method).toBe('GET');
		expect(sent.headers.get('upgrade')).toBe('websocket');
		expect(sent.headers.get('sec-websocket-key')).toBe('dGhlIHNhbXBsZSBub25jZQ==');
		expect(JSON.parse(sent.headers.get('x-live-viewer')!)).toEqual({
			...viewer,
			organizationId: 'org-a'
		});
		// The member's cookie stays in the app.
		expect(sent.headers.get('cookie')).toBeNull();
	});

	it('answers a refusal as JSON the route can add headers to, never a throw', async () => {
		const frozen = () => {
			const refused = liveRefusal(400, 'invalid_cursor');
			// As a response from a Durable Object stub is: its headers cannot be changed.
			Object.defineProperty(refused, 'headers', { value: Object.freeze(refused.headers) });
			return refused;
		};
		const { stub } = upgrading([frozen]);
		const response = await namespaceOf(stub).adapter.live(key, viewer, upgrade());

		expect(response.status).toBe(400);
		response.headers.append('set-cookie', 'bookmark=1');
		expect(await response.json()).toMatchObject({ error: { code: 'invalid_cursor' } });
		expect(
			(
				await namespaceOf(upgrading([() => liveRefusal(429, 'too_many')]).stub).adapter.live(
					key,
					viewer,
					upgrade()
				)
			).status
		).toBe(429);
	});

	it('adopts a pre-stage-4 home once and asks again, or answers not found', async () => {
		const { stub, requests } = upgrading([
			() => liveRefusal(409, 'unowned'),
			() => liveRefusal(404, 'not_found')
		]);
		const { adapter, lookups } = namespaceOf(stub);
		const response = await adapter.live(key, viewer, upgrade());
		expect(requests).toHaveLength(2);
		expect(lookups).toEqual(['agent-1']);
		expect(stub.adopted).toEqual([owner]);
		expect(response.status).toBe(404);

		// No listing to adopt from: the home stays unowned, and the caller sees not found.
		const orphan = upgrading([() => liveRefusal(409, 'unowned')]);
		const refused = await namespaceOf(orphan.stub, null).adapter.live(key, viewer, upgrade());
		expect(orphan.requests).toHaveLength(1);
		expect(refused.status).toBe(404);
		expect(await refused.json()).toMatchObject({ error: { code: 'not_found' } });
	});

	it("re-wraps an accepted upgrade with the client's socket, so SvelteKit may add headers", async () => {
		// Node's Response refuses a 101; the Workers runtime's carries the socket.
		const made: { body: unknown; init: Record<string, unknown> }[] = [];
		vi.stubGlobal(
			'Response',
			class {
				constructor(body: unknown, init: Record<string, unknown>) {
					made.push({ body, init });
				}
			}
		);
		const socket = { the: 'client socket' };
		const accepted = {
			status: 101,
			webSocket: socket,
			headers: new Headers({ 'x-live-catch-up': '3' })
		};
		const { stub } = upgrading([() => accepted]);

		const response = await namespaceOf(stub).adapter.live(key, viewer, upgrade());

		expect(response).not.toBe(accepted);
		expect(made).toEqual([
			{ body: null, init: { status: 101, webSocket: socket, headers: { 'x-live-catch-up': '3' } } }
		]);
	});
});

describe("the internal calls that reach a home's sockets", () => {
	it('drops a viewer by agent id, with no owner check and no directory read', async () => {
		const dropped: string[] = [];
		const stub = {
			async dropViewer(viewer: string) {
				dropped.push(viewer);
				return { closed: 2 };
			}
		};
		const { adapter, lookups } = namespaceOf(stub);
		expect(await adapter.dropViewer('agent-1', 'user:ana')).toEqual({ closed: 2 });
		expect(dropped).toEqual(['user:ana']);
		expect(lookups).toEqual([]);
	});

	it('relays a chunk of a reply being written, and answers who is watching', async () => {
		const chunks: unknown[] = [];
		const stub = {
			async stream(chunk: unknown) {
				chunks.push(chunk);
				return { watching: 1 };
			}
		};
		const namespace = {
			idFromName: (name: string) => name,
			get: () => stub,
			jurisdiction: () => namespace
		} as unknown as Env['AGENT_HOME'];
		const chunk = { causeId: 'm-1', answering: null, attempt: 1, seq: 0, text: 'Creating' };
		const answer = createTurnHomes(namespace).stream('agent-1', chunk);
		expect(answer).toBeInstanceOf(Promise);
		expect(await answer).toEqual({ watching: 1 });
		expect(chunks).toEqual([chunk]);
	});
});
