import { describe, expect, it } from 'vitest';

import type { AgentListing, HomeOwner } from '../../domain/agent';
import { AgentNotFoundError } from '../../domain/errors';
import { createAgentHomes } from './agent-homes';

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
			async signingSecret() {
				return state.owner === null ? ('not_found' as const) : null;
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
		await expect(
			homes({ owner: null }, null).adapter.signingSecret('agent-1')
		).rejects.toBeInstanceOf(AgentNotFoundError);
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
