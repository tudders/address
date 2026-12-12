import { describe, expect, it } from 'vitest';

import { birthAgent } from './birth-agent';
import { AgentLimitError, HomeUnavailableError, InvalidBirthError } from '../domain/errors';
import type { AgentListing } from '../domain/agent';
import type { AgentDirectory } from '../ports/agent-directory';
import type { AgentHomes, HomeBirth } from '../ports/agent-homes';
import type { MailRoute, MailRoutes } from '../ports/mail-routes';
import type { AgentsDependencies } from './dependencies';
import { inboxNotUsed, testIds } from './not-used.testing';
import { chainReceipt } from '../domain/receipt';

const bornAt = new Date('2026-12-05T10:00:00Z');

function memoryDirectory(): AgentDirectory & { listings: AgentListing[] } {
	const listings: AgentListing[] = [];
	return {
		listings,
		async register(listing) {
			listings.push(listing);
		},
		async release(agentId) {
			listings.splice(
				listings.findIndex((listing) => listing.agentId === agentId),
				1
			);
		},
		async listForOrganisation(organizationId) {
			return {
				items: listings.filter((listing) => listing.organizationId === organizationId),
				next: null
			};
		},
		async firstInOrganisation(organizationId, limit) {
			return listings
				.filter((listing) => listing.organizationId === organizationId)
				.slice(0, limit)
				.map((listing) => listing.agentId);
		},
		async findInOrganisation(organizationId, agentId) {
			return (
				listings.find(
					(listing) => listing.organizationId === organizationId && listing.agentId === agentId
				) ?? null
			);
		},
		async findById(agentId) {
			return listings.find((listing) => listing.agentId === agentId) ?? null;
		},
		async project() {}
	};
}

function memoryRoutes(): MailRoutes & { routes: Map<string, MailRoute> } {
	const routes = new Map<string, MailRoute>();
	return {
		routes,
		async put(localPart, route) {
			routes.set(localPart, route);
		},
		async find(localPart) {
			return routes.get(localPart) ?? null;
		}
	};
}

function memoryHomes(options: { fail?: boolean } = {}): AgentHomes & { births: HomeBirth[] } {
	const births: HomeBirth[] = [];
	return {
		births,
		async birth(birth) {
			if (options.fail) throw new Error('object unreachable');
			births.push(birth);
			return chainReceipt(
				{
					actor: birth.actor,
					verb: 'create',
					target: `agent:${birth.agentId}`,
					targetVersion: 1,
					result: 'ok',
					contentHash: 'sha256:test'
				},
				{ id: 'receipt-1', occurredAt: birth.bornAt, cause: null }
			);
		},
		async profile() {
			throw new Error('Not used by birth.');
		},
		async amend() {
			throw new Error('Not used by birth.');
		},
		async trail() {
			return { items: [], next: null };
		},
		async messages() {
			return { items: [], next: null };
		},
		async post() {
			throw new Error('Not used by birth.');
		},
		...inboxNotUsed
	};
}

function deps(options: { homes?: ReturnType<typeof memoryHomes> } = {}) {
	return {
		directory: memoryDirectory(),
		homes: options.homes ?? memoryHomes(),
		routes: memoryRoutes(),
		...testIds(),
		now: () => bornAt
	} satisfies AgentsDependencies;
}

const scout = {
	organizationId: 'org-a',
	userId: 'user-1',
	name: 'Scout',
	purpose: 'Find gardening forums worth joining'
};

describe('birthing an agent', () => {
	it('lists the agent under a new id and records its birth in its home', async () => {
		const world = deps();

		const result = await birthAgent(world, scout);

		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.value.listing).toEqual({
			agentId: 'agent-1',
			address: 'agent:agent-1',
			name: 'Scout',
			purpose: 'Find gardening forums worth joining',
			organizationId: 'org-a',
			bornByUserId: 'user-1',
			jurisdiction: null,
			bornAt
		});
		expect(result.value.receipt).toMatchObject({
			verb: 'create',
			target: 'agent:agent-1',
			actor: 'user:user-1',
			witness: 'platform',
			causeId: null
		});
		expect(world.homes.births).toHaveLength(1);
	});

	it('records in the home who owns the agent, who birthed it, and where it lives', async () => {
		const world = deps();

		await birthAgent(world, scout);

		expect(world.homes.births[0].owner).toEqual({
			organizationId: 'org-a',
			bornBy: 'user:user-1',
			jurisdiction: null
		});
	});

	it('refuses a sixth agent in one organisation, and makes nothing for it', async () => {
		const world = deps();
		for (let n = 0; n < 5; n++) {
			expect((await birthAgent(world, scout)).ok).toBe(true);
		}

		const sixth = await birthAgent(world, scout);
		const elsewhere = await birthAgent(world, { ...scout, organizationId: 'org-b' });

		expect(sixth).toEqual({ ok: false, error: expect.any(AgentLimitError) });
		expect(sixth.ok === false && sixth.error.message).toBe(
			'An organisation can have at most 5 agents for now.'
		);
		expect(elsewhere.ok).toBe(true);
		expect(world.homes.births).toHaveLength(6);
		expect(world.routes.routes.size).toBe(6);
	});

	it("gives the owner the agent's first mail address, routed and recorded with the birth", async () => {
		const world = deps();

		const result = await birthAgent(world, scout);

		if (!result.ok) throw result.error;
		const address = result.value.ownerAddress;
		expect(address).toMatchObject({
			givenTo: 'user:user-1',
			label: 'Owner',
			policy: { accept: 'anyone' },
			until: null,
			revokedAt: null
		});
		expect(address.localPart).toMatch(/^scout\./);
		expect(world.routes.routes.get(address.localPart)).toEqual({
			agentId: 'agent-1',
			addressId: address.id,
			jurisdiction: null
		});
		expect(world.homes.births[0].ownerAddress).toMatchObject({
			id: address.id,
			localPart: address.localPart,
			actor: 'user:user-1'
		});
	});

	it('lets two owners name their agents the same, because nothing about birth is scarce', async () => {
		const world = deps();

		const first = await birthAgent(world, scout);
		const second = await birthAgent(world, { ...scout, organizationId: 'org-b', userId: 'user-2' });

		expect(first.ok && second.ok).toBe(true);
		expect(world.directory.listings.map((listing) => listing.name)).toEqual(['Scout', 'Scout']);
		expect(new Set(world.directory.listings.map((listing) => listing.agentId)).size).toBe(2);
	});

	it('refuses a malformed request before touching the directory', async () => {
		const world = deps();

		const result = await birthAgent(world, { ...scout, purpose: ' ' });

		expect(result).toEqual({ ok: false, error: expect.any(InvalidBirthError) });
		expect(world.directory.listings).toHaveLength(0);
	});

	it('releases the listing when the home cannot be opened, so no listing points at nothing', async () => {
		const world = deps({ homes: memoryHomes({ fail: true }) });

		const result = await birthAgent(world, scout);

		expect(result).toEqual({ ok: false, error: expect.any(HomeUnavailableError) });
		expect(await world.directory.findInOrganisation('org-a', 'agent-1')).toBeNull();
	});
});
