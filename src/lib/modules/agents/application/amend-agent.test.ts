import { describe, expect, it } from 'vitest';

import { amendAgent } from './amend-agent';
import type { AgentsDependencies } from './dependencies';
import { inboxNotUsed, routesNotUsed, testIds } from './not-used.testing';
import type { AgentListing } from '../domain/agent';
import { AgentNotFoundError, HomeUnavailableError, InvalidAmendmentError } from '../domain/errors';
import { chainReceipt } from '../domain/receipt';
import type { AgentDirectory } from '../ports/agent-directory';
import type { AgentHomes, HomeAmendment } from '../ports/agent-homes';

const at = new Date('2026-12-09T10:00:00Z');

const scout: AgentListing = {
	agentId: 'agent-1',
	address: 'agent:agent-1',
	name: 'Scout',
	purpose: 'Find forums',
	organizationId: 'org-a',
	bornByUserId: 'user-1',
	bornAt: at
};

function world(options: { homeFails?: boolean } = {}) {
	const amendments: { agentId: string; change: HomeAmendment }[] = [];
	const projections: unknown[] = [];

	const directory: AgentDirectory = {
		register: async () => {},
		release: async () => {},
		listForOrganisation: async () => ({ items: [scout], next: null }),
		findInOrganisation: async (organizationId, agentId) =>
			organizationId === scout.organizationId && agentId === scout.agentId ? scout : null,
		findById: async () => null,
		project: async (projection) => {
			projections.push(projection);
		}
	};

	const homes: AgentHomes = {
		birth: async () => {
			throw new Error('Not used by amend.');
		},
		profile: async () => null,
		trail: async () => ({ items: [], next: null }),
		messages: async () => ({ items: [], next: null }),
		post: async () => {
			throw new Error('Not used by amend.');
		},
		...inboxNotUsed,
		async amend(agentId, change) {
			if (options.homeFails) throw new Error('object unreachable');
			amendments.push({ agentId, change });
			return {
				profile: {
					agentId,
					address: scout.address,
					name: change.amendment.name ?? scout.name,
					purpose: change.amendment.purpose ?? scout.purpose,
					discoverable: change.amendment.discoverable ?? true,
					version: 2,
					bornAt: scout.bornAt
				},
				receipt: chainReceipt(
					{
						actor: change.actor,
						verb: 'update',
						target: scout.address,
						targetVersion: 2,
						result: 'ok',
						contentHash: 'sha256:test'
					},
					{ id: 'receipt-2', occurredAt: change.at, cause: null }
				)
			};
		}
	};

	const deps: AgentsDependencies = {
		directory,
		homes,
		routes: routesNotUsed,
		...testIds(),
		now: () => at
	};
	return { deps, amendments, projections };
}

const caller = { organizationId: 'org-a', userId: 'user-9', agentId: 'agent-1' };

describe('amending an agent', () => {
	it("changes the home as the caller, and leaves the directory to the home's outbox", async () => {
		const { deps, amendments, projections } = world();

		const result = await amendAgent(deps, { ...caller, name: ' Scout II ', discoverable: false });

		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(amendments).toEqual([
			{
				agentId: 'agent-1',
				change: { amendment: { name: 'Scout II', discoverable: false }, actor: 'user:user-9', at }
			}
		]);
		expect(result.value.profile).toMatchObject({ name: 'Scout II', discoverable: false });
		expect(result.value.receipt).toMatchObject({ verb: 'update', actor: 'user:user-9' });
		expect(projections).toEqual([]);
	});

	it('answers not found for another organisation, exactly as for no agent', async () => {
		const { deps, amendments } = world();

		const elsewhere = await amendAgent(deps, { ...caller, organizationId: 'org-b', name: 'X' });
		const missing = await amendAgent(deps, { ...caller, agentId: 'nobody', name: 'X' });

		expect(elsewhere).toEqual({ ok: false, error: expect.any(AgentNotFoundError) });
		expect(missing).toEqual(elsewhere);
		expect(amendments).toEqual([]);
	});

	it('refuses an empty or malformed change before looking anything up', async () => {
		const { deps, amendments } = world();

		expect(await amendAgent(deps, caller)).toEqual({
			ok: false,
			error: expect.any(InvalidAmendmentError)
		});
		expect(await amendAgent(deps, { ...caller, name: '' })).toEqual({
			ok: false,
			error: expect.any(InvalidAmendmentError)
		});
		expect(amendments).toEqual([]);
	});

	it('reports an unreachable home as transient', async () => {
		const { deps } = world({ homeFails: true });

		expect(await amendAgent(deps, { ...caller, name: 'X' })).toEqual({
			ok: false,
			error: expect.any(HomeUnavailableError)
		});
	});
});
