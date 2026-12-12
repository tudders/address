import { describe, expect, it } from 'vitest';

import { birthAgent } from './birth-agent';
import {
	AgentLimitError,
	BirthConflictError,
	HomeUnavailableError,
	InvalidBirthError
} from '../domain/errors';
import { constitutionOf, type AgentListing } from '../domain/agent';
import type { AgentDirectory } from '../ports/agent-directory';
import type { AgentHomes, HomeBirth } from '../ports/agent-homes';
import type { MailRoute, MailRoutes } from '../ports/mail-routes';
import type { AgentsDependencies } from './dependencies';
import { inboxNotUsed, testIds } from './not-used.testing';
import { chainReceipt, type Receipt } from '../domain/receipt';
import { contentHashOf } from './content-hash';
import type { IssuedAddress } from '../domain/mail-address';

const bornAt = new Date('2026-12-05T10:00:00Z');

type Listed = AgentListing & { birthKey?: string | null };

function memoryDirectory(): AgentDirectory & { listings: Listed[] } {
	const listings: Listed[] = [];
	return {
		listings,
		async register(listing) {
			const taken = listings.some(
				(other) =>
					other.agentId === listing.agentId ||
					(listing.birthKey &&
						other.bornByUserId === listing.bornByUserId &&
						other.birthKey === listing.birthKey)
			);
			if (taken) return 'exists';
			listings.push(listing);
			return 'registered';
		},
		async findByBirthKey(userId, birthKey) {
			return (
				listings.find(
					(listing) => listing.bornByUserId === userId && listing.birthKey === birthKey
				) ?? null
			);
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

/**
 * A home per agent id. `fail` never opens; `commitThenThrow` records the birth and then throws, as a
 * home whose answer was lost would.
 */
function memoryHomes(
	options: { fail?: boolean; commitThenThrow?: boolean } = {}
): AgentHomes & { births: HomeBirth[] } {
	const births: HomeBirth[] = [];
	const born = new Map<string, { receipt: Receipt; ownerAddress: IssuedAddress }>();
	return {
		births,
		async birth(birth) {
			if (options.fail) throw new Error('object unreachable');
			const first = born.get(birth.agentId);
			if (first) return first.receipt;
			births.push(birth);
			const receipt = chainReceipt(
				{
					actor: birth.actor,
					verb: 'create',
					target: `agent:${birth.agentId}`,
					targetVersion: 1,
					result: 'ok',
					contentHash: await contentHashOf(constitutionOf(birth))
				},
				{ id: `receipt-${birth.agentId}`, occurredAt: birth.bornAt, cause: null }
			);
			const { ownerAddress: issue } = birth;
			born.set(birth.agentId, {
				receipt,
				ownerAddress: {
					id: issue.id,
					localPart: issue.localPart,
					givenTo: issue.givenTo,
					label: issue.label,
					policy: issue.policy,
					until: issue.until,
					issuedAt: issue.at,
					revokedAt: null
				}
			});
			if (options.commitThenThrow) throw new Error('the answer was lost');
			return receipt;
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
		...inboxNotUsed,
		birthOf: async (agentId) => {
			const record = born.get(agentId);
			if (!record) return null;
			const birth = births.find((one) => one.agentId === agentId)!;
			return {
				profile: {
					agentId,
					address: `agent:${agentId}` as const,
					name: birth.name,
					purpose: birth.purpose,
					version: 1,
					discoverable: true,
					bornAt: birth.bornAt
				},
				...record
			};
		}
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

	describe('with a clientId', () => {
		const keyed = { ...scout, clientId: 'birth-k' };

		it('answers a retry with the same agent, owner address, and birth receipt', async () => {
			const world = deps();

			const first = await birthAgent(world, keyed);
			const retry = await birthAgent(world, keyed);

			if (!first.ok || !retry.ok) throw new Error('expected two births');
			expect(retry.value.listing.agentId).toBe(first.value.listing.agentId);
			expect(retry.value.ownerAddress).toEqual(first.value.ownerAddress);
			expect(retry.value.receipt).toEqual(first.value.receipt);
			expect(world.directory.listings).toHaveLength(1);
			expect(world.homes.births).toHaveLength(1);
		});

		it('refuses the same key with a different name as a conflict, and makes nothing', async () => {
			const world = deps();
			await birthAgent(world, keyed);

			const changed = await birthAgent(world, { ...keyed, name: 'Ranger' });

			expect(changed).toEqual({ ok: false, error: expect.any(BirthConflictError) });
			expect(changed.ok === false && changed.error.code).toBe('conflict');
			expect(world.directory.listings).toHaveLength(1);
		});

		it('returns the agent on a retry at the cap, not agent_limit', async () => {
			const world = deps();
			for (let n = 0; n < 4; n++) await birthAgent(world, scout);
			const fifth = await birthAgent(world, keyed);

			const retry = await birthAgent(world, keyed);

			if (!fifth.ok || !retry.ok) throw new Error('expected the fifth agent back');
			expect(retry.value.listing.agentId).toBe(fifth.value.listing.agentId);
			expect(world.directory.listings).toHaveLength(5);
		});

		it('scopes keys to the member, so two members may use the same key', async () => {
			const world = deps();

			const mine = await birthAgent(world, keyed);
			const theirs = await birthAgent(world, { ...keyed, userId: 'user-2' });

			expect(mine.ok && theirs.ok).toBe(true);
			expect(world.directory.listings).toHaveLength(2);
		});

		it('refuses a key that is not shaped like a clientId', async () => {
			const result = await birthAgent(deps(), { ...scout, clientId: 'not a key!' });
			expect(result).toEqual({ ok: false, error: expect.any(InvalidBirthError) });
		});
	});

	it('checks the home before releasing the listing: a home that committed and threw is born', async () => {
		const world = deps({ homes: memoryHomes({ commitThenThrow: true }) });

		const result = await birthAgent(world, scout);

		if (!result.ok) throw result.error;
		expect(result.value.listing.agentId).toBe('agent-1');
		expect(result.value.receipt.target).toBe('agent:agent-1');
		expect(await world.directory.findInOrganisation('org-a', 'agent-1')).not.toBeNull();
	});
});
