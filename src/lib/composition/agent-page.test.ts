import { beforeEach, describe, expect, it } from 'vitest';

import type { AgentOpening } from '$lib/modules/agents/server';

// The agent page's first read (agents stage 8): one call to the agent's home, whoever asks. The
// agents module is the real one; only the Durable Object namespace is a stand-in that records every
// call made to a home, because E2E cannot count them. It lives here, not beside the page, because
// `architecture:check` forbids anything under src/routes from importing a route.

const page = await import('../../routes/app/agents/[agent]/+page.server');

const agentId = '01m9dg51rbfpnpkgmptc3wxkxv';
const at = new Date('2026-12-13T10:00:00Z');

const hook = (id: string, givenTo: string, scheme: 'v1' | 'legacy' = 'v1') => ({
	id,
	givenTo,
	label: null,
	trust: 'content' as const,
	scope: null,
	dailyTurns: null,
	scheme,
	issuedAt: at,
	revokedAt: null,
	turnsToday: 0,
	lastDeliveryAt: null
});

const message = {
	id: 'm-1',
	agent: `agent:${agentId}` as const,
	author: 'user:sam',
	body: 'What can you do?',
	createdAt: at,
	causeId: null,
	status: 'answered' as const,
	reason: null,
	clientId: 'c-1',
	answering: null,
	cursor: 'bTIuM3drZGtrdg'
};

const opening: AgentOpening = {
	profile: {
		agentId,
		address: `agent:${agentId}`,
		name: 'Scout',
		purpose: 'Finds things.',
		version: 1,
		discoverable: true,
		bornAt: at
	},
	chat: { items: [message], older: 'aDEuM3drZGtrdg', head: 'bTIuM3drZGtrdg' },
	approvals: { items: [], next: null },
	inbox: { items: [], next: null },
	addresses: { items: [], next: null },
	hooks: {
		items: [hook('h1', 'Zapier: allotment form'), hook('legacy', 'Legacy webhook', 'legacy')],
		next: null
	},
	trail: { items: [], next: null }
};

/** Every call made to a home, as `[method, ...arguments]`. */
const homeCalls: unknown[][] = [];
let homeAnswer: unknown = opening;

const stub = new Proxy(
	{},
	{
		get: (_target, method: string) =>
			method === 'then'
				? undefined
				: async (...args: unknown[]) => {
						homeCalls.push([method, ...args]);
						return homeAnswer;
					}
	}
);

const platform = {
	env: {
		AGENT_HOME: { idFromName: (name: string) => name, get: () => stub },
		AGENT_EMAIL_DOMAIN: 'agents.test'
	}
} as unknown as App.Platform;

function localsAs(role: 'admin' | 'user') {
	return {
		user: { id: 'user-1' },
		session: { activeOrganizationId: 'org-a' },
		organisationRole: async () => role
	} as unknown as App.Locals;
}

type Loaded = Record<string, unknown> & { canManage: boolean };

/** How often a load waited for the layout above it. A session with its organisation never does. */
let parentCalls = 0;

function load(role: 'admin' | 'user', agent = agentId, locals = localsAs(role)) {
	type Load = (event: never) => Promise<Loaded>;
	return (page.load as unknown as Load)({
		locals,
		params: { agent },
		platform,
		parent: async () => {
			parentCalls++;
			return { organizationId: 'org-own' };
		},
		url: new URL(`https://address.example/app/agents/${agent}`)
	} as never);
}

/** Every section's data, awaited: what the page is given in the end. */
async function settled(data: Loaded) {
	const entries = await Promise.all(
		Object.entries(data).map(async ([key, value]) => [key, await value] as const)
	);
	return Object.fromEntries(entries);
}

beforeEach(() => {
	homeCalls.length = 0;
	parentCalls = 0;
	homeAnswer = opening;
});

describe('the agent page', () => {
	it('makes one call to the home, and fills every section from it', async () => {
		const data = await settled(await load('admin'));

		expect(homeCalls).toEqual([['opening', 'org-a']]);
		expect(data.agent).toEqual({ agentId, address: `agent:${agentId}`, name: 'Scout' });
		expect(data.profile).toEqual(opening.profile);
		// The chat is the latest page and the feed's head, never the conversation from its start.
		expect(data.messages).toEqual(opening.chat);
		expect(data.inbox).toEqual(opening.inbox);
		expect(data.addresses).toEqual([]);
		expect(data.trail).toEqual([]);
		expect(data.approvals).toEqual([]);
		expect(data.emailDomain).toBe('agents.test');
	});

	it('gives each section its own promise, already resolved', async () => {
		const data = await load('admin');

		for (const section of [
			'profile',
			'messages',
			'inbox',
			'hooks',
			'addresses',
			'trail',
			'approvals'
		]) {
			expect(data[section]).toBeInstanceOf(Promise);
		}
	});

	it('gives a member the same answer as an admin, without the controls', async () => {
		const admin = await settled(await load('admin'));
		const member = await settled(await load('user'));

		expect(admin.canManage).toBe(true);
		expect(member.canManage).toBe(false);
		expect({ ...member, canManage: true }).toEqual(admin);
		// Each load is one call: the member's read is not a different one.
		expect(homeCalls).toEqual([
			['opening', 'org-a'],
			['opening', 'org-a']
		]);
	});

	it('shows every member the hooks, the legacy one included, and never a secret', async () => {
		const data = await settled(await load('user'));

		expect(data.hooks).toMatchObject([
			{
				id: 'h1',
				givenTo: 'Zapier: allotment form',
				url: `https://address.example/hooks/agents/${agentId}/h1`
			},
			{ id: 'legacy', scheme: 'legacy', url: `https://address.example/hooks/agents/${agentId}` }
		]);
		const text = JSON.stringify(data);
		expect(text).not.toContain('secret');
		expect(text).not.toContain('whsec_');
	});

	it("answers 404 for another organisation's agent, still in one call", async () => {
		homeAnswer = 'not_found';

		await expect(load('user')).rejects.toMatchObject({ status: 404 });
		expect(homeCalls).toEqual([['opening', 'org-a']]);
	});

	it('never waits for the layout when the session carries its organisation', async () => {
		await load('user');

		expect(parentCalls).toBe(0);
	});

	it('asks as the organisation the layout gave a session that arrived with none', async () => {
		// A member an admin removed: their session's organisation was cleared, and the layout has
		// just given them another. In it, this agent does not exist: 404, never a 500.
		homeAnswer = 'not_found';
		const removed = { ...localsAs('user'), session: { activeOrganizationId: null } };

		await expect(load('user', agentId, removed as unknown as App.Locals)).rejects.toMatchObject({
			status: 404
		});
		expect(parentCalls).toBe(1);
		expect(homeCalls).toEqual([['opening', 'org-own']]);
	});

	it('answers 404 for an id that can never name an agent, with no call at all', async () => {
		await expect(load('user', 'not-an-agent')).rejects.toMatchObject({ status: 404 });
		expect(homeCalls).toEqual([]);
	});
});
