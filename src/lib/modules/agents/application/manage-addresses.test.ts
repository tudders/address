import { describe, expect, it } from 'vitest';

import type { AgentListing } from '../domain/agent';
import {
	AddressNotFoundError,
	AgentNotFoundError,
	InvalidAddressRequestError
} from '../domain/errors';
import type { IssuedAddress } from '../domain/mail-address';
import { chainReceipt } from '../domain/receipt';
import type { AddressIssue, AgentHomes } from '../ports/agent-homes';
import type { MailRoute } from '../ports/mail-routes';
import type { AgentsDependencies } from './dependencies';
import { issueAddress, revokeAddress } from './manage-addresses';
import { inboxNotUsed, testIds } from './not-used.testing';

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

function receipt(verb: 'grant' | 'revoke', actor: string) {
	return chainReceipt(
		{
			actor,
			verb,
			target: 'agent:agent-1/address/x',
			targetVersion: 1,
			result: 'ok',
			contentHash: 'sha256:test'
		},
		{ id: `${verb}-1`, occurredAt: at, cause: null }
	);
}

function world() {
	const issued = new Map<string, IssuedAddress>();
	const routes = new Map<string, MailRoute>();
	const homes: AgentHomes = {
		...inboxNotUsed,
		birth: async () => {
			throw new Error('Not used.');
		},
		profile: async () => null,
		amend: async () => {
			throw new Error('Not used.');
		},
		trail: async () => ({ items: [], next: null }),
		messages: async () => ({ items: [], next: null }),
		post: async () => {
			throw new Error('Not used.');
		},
		async issueAddress(agentId, issue: AddressIssue) {
			const address: IssuedAddress = {
				id: issue.id,
				localPart: issue.localPart,
				givenTo: issue.givenTo,
				label: issue.label,
				policy: issue.policy,
				until: issue.until,
				issuedAt: issue.at,
				revokedAt: null
			};
			issued.set(issue.id, address);
			return { address, receipt: receipt('grant', issue.actor) };
		},
		async revokeAddress(agentId, addressId, change) {
			const address = issued.get(addressId);
			if (!address) throw new AddressNotFoundError();
			const revoked = { ...address, revokedAt: change.at };
			issued.set(addressId, revoked);
			return { address: revoked, receipt: receipt('revoke', change.actor) };
		}
	};
	const deps: AgentsDependencies = {
		directory: {
			register: async () => {},
			release: async () => {},
			listForOrganisation: async () => ({ items: [scout], next: null }),
			findInOrganisation: async (organizationId, agentId) =>
				organizationId === scout.organizationId && agentId === scout.agentId ? scout : null,
			findById: async () => null,
			project: async () => {}
		},
		homes,
		routes: {
			put: async (localPart, route) => {
				routes.set(localPart, route);
			},
			find: async (localPart) => routes.get(localPart) ?? null
		},
		...testIds(),
		now: () => at
	};
	return { deps, issued, routes };
}

const owner = { organizationId: 'org-a', userId: 'user-1', agentId: 'agent-1' };

describe('giving out an address', () => {
	it('makes a fresh address for the agent, routes it, and records who it went to', async () => {
		const { deps, routes } = world();

		const result = await issueAddress(deps, {
			...owner,
			givenTo: 'list:gardening',
			accept: 'sender',
			sender: 'news@example.com'
		});

		if (!result.ok) throw result.error;
		const { address, receipt } = result.value;
		expect(address).toMatchObject({
			givenTo: 'list:gardening',
			policy: { accept: 'sender', sender: 'news@example.com' },
			issuedAt: at
		});
		expect(address.localPart).toMatch(/^scout\./);
		expect(routes.get(address.localPart)).toEqual({ agentId: 'agent-1', addressId: address.id });
		expect(receipt).toMatchObject({ verb: 'grant', actor: 'user:user-1' });
	});

	it('gives every address its own local part, so one can be taken back alone', async () => {
		const { deps } = world();
		const first = await issueAddress(deps, { ...owner, givenTo: 'a' });
		const second = await issueAddress(deps, { ...owner, givenTo: 'b' });
		if (!first.ok || !second.ok) throw new Error('issue failed');
		expect(first.value.address.localPart).not.toBe(second.value.address.localPart);
	});

	it("refuses another organisation's agent, and a request it cannot read", async () => {
		const { deps, routes } = world();
		expect(await issueAddress(deps, { ...owner, organizationId: 'org-b', givenTo: 'x' })).toEqual({
			ok: false,
			error: expect.any(AgentNotFoundError)
		});
		expect(await issueAddress(deps, { ...owner, givenTo: ' ' })).toEqual({
			ok: false,
			error: expect.any(InvalidAddressRequestError)
		});
		expect(routes.size).toBe(0);
	});
});

describe('taking an address back', () => {
	it('revokes it with a receipt naming who did it', async () => {
		const { deps } = world();
		const given = await issueAddress(deps, { ...owner, givenTo: 'list:gardening' });
		if (!given.ok) throw given.error;

		const result = await revokeAddress(deps, { ...owner, addressId: given.value.address.id });

		if (!result.ok) throw result.error;
		expect(result.value.address.revokedAt).toEqual(at);
		expect(result.value.receipt).toMatchObject({ verb: 'revoke', actor: 'user:user-1' });
	});

	it('answers not found for an address the agent never issued', async () => {
		const { deps } = world();
		expect(await revokeAddress(deps, { ...owner, addressId: 'nope' })).toEqual({
			ok: false,
			error: expect.any(AddressNotFoundError)
		});
	});
});
