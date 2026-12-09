import { describe, expect, it } from 'vitest';

import { birthAgent } from './birth-agent';
import { HandleTakenError, HomeUnavailableError, InvalidBirthError } from '../domain/errors';
import type { AgentListing } from '../domain/agent';
import type { AgentDirectory } from '../ports/agent-directory';
import type { AgentHomes, HomeBirth } from '../ports/agent-homes';
import type { AgentsDependencies } from './dependencies';
import { inboxNotUsed } from './not-used.testing';
import { chainReceipt } from '../domain/receipt';

const bornAt = new Date('2026-12-05T10:00:00Z');

function memoryDirectory(): AgentDirectory & { listings: AgentListing[] } {
	const listings: AgentListing[] = [];
	return {
		listings,
		async claim(listing) {
			if (listings.some((existing) => existing.handle === listing.handle)) return 'taken';
			listings.push(listing);
			return 'claimed';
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
		async findInOrganisation(organizationId, handle) {
			return (
				listings.find(
					(listing) => listing.organizationId === organizationId && listing.handle === handle
				) ?? null
			);
		},
		async findByHandle(handle) {
			return listings.find((listing) => listing.handle === handle) ?? null;
		},
		async project() {}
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
					target: `agent:${birth.handle}`,
					targetVersion: 1,
					result: 'ok',
					contentHash: 'sha256:test'
				},
				{ id: 'receipt-1', occurredAt: birth.bornAt, cause: null }
			);
		},
		async profile() {
			return null;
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
	let next = 0;
	return {
		directory: memoryDirectory(),
		homes: options.homes ?? memoryHomes(),
		newId: () => `agent-${++next}`,
		now: () => bornAt
	} satisfies AgentsDependencies;
}

const scout = {
	organizationId: 'org-a',
	userId: 'user-1',
	handle: 'scout',
	name: 'Scout',
	purpose: 'Find gardening forums worth joining'
};

describe('birthing an agent', () => {
	it('lists the agent with its address and records its birth in its home', async () => {
		const world = deps();

		const result = await birthAgent(world, scout);

		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.value.listing).toMatchObject({
			agentId: 'agent-1',
			handle: 'scout',
			address: 'agent:scout',
			organizationId: 'org-a',
			bornByUserId: 'user-1',
			bornAt
		});
		expect(result.value.receipt).toMatchObject({
			verb: 'create',
			target: 'agent:scout',
			actor: 'user:user-1',
			witness: 'platform',
			causeId: null
		});
		expect(world.homes.births).toHaveLength(1);
	});

	it('refuses a taken handle, even from another organisation, and opens no home', async () => {
		const world = deps();
		await birthAgent(world, scout);

		const result = await birthAgent(world, { ...scout, organizationId: 'org-b', userId: 'user-2' });

		expect(result).toEqual({ ok: false, error: expect.any(HandleTakenError) });
		expect(world.directory.listings).toHaveLength(1);
		expect(world.homes.births).toHaveLength(1);
	});

	it('refuses a malformed request before touching the directory', async () => {
		const world = deps();

		const result = await birthAgent(world, { ...scout, handle: 'Bad Handle!' });

		expect(result).toEqual({ ok: false, error: expect.any(InvalidBirthError) });
		expect(world.directory.listings).toHaveLength(0);
	});

	it('releases the handle when the home cannot be opened, so no listing points at nothing', async () => {
		const world = deps({ homes: memoryHomes({ fail: true }) });

		const result = await birthAgent(world, scout);

		expect(result).toEqual({ ok: false, error: expect.any(HomeUnavailableError) });
		expect(await world.directory.findInOrganisation('org-a', 'scout')).toBeNull();
	});
});
