import { describe, expect, it } from 'vitest';

import { createMemberAddresses } from './member-addresses';
import type { OrganisationMember } from '../../ports/membership-directory';

function memoryKv() {
	const values = new Map<string, string>();
	const kv = {
		async get(name: string) {
			const value = values.get(name);
			return value === undefined ? null : JSON.parse(value);
		},
		async put(name: string, value: string) {
			values.set(name, value);
		},
		async delete(name: string) {
			values.delete(name);
		}
	};
	return { kv: kv as unknown as KVNamespace, values };
}

const member = (email: string): OrganisationMember => ({
	id: email,
	userId: email,
	name: email,
	email,
	role: 'admin',
	joinedAt: new Date(0).toISOString()
});

describe('member addresses', () => {
	it('fills from the members on a miss, then answers from KV without reading them again', async () => {
		const { kv, values } = memoryKv();
		let reads = 0;
		const people = [member('Sam@Example.org'), member('carol@example.org')];
		const addresses = createMemberAddresses(kv, {
			async listMembers() {
				reads++;
				return people;
			}
		});

		expect(await addresses.addressesOf('org-1')).toEqual(['sam@example.org', 'carol@example.org']);
		expect(await addresses.addressesOf('org-1')).toEqual(['sam@example.org', 'carol@example.org']);
		expect(reads).toBe(1);
		expect(values.has('org-emails:org-1')).toBe(true);
	});

	it('rewrites the record on a membership change, and forgets a deleted organisation', async () => {
		const { kv, values } = memoryKv();
		const people = [member('sam@example.org'), member('carol@example.org')];
		const addresses = createMemberAddresses(kv, { listMembers: async () => people });
		await addresses.addressesOf('org-1');

		people.pop();
		await addresses.refresh('org-1');
		expect(await addresses.addressesOf('org-1')).toEqual(['sam@example.org']);

		await addresses.forget('org-1');
		expect(values.has('org-emails:org-1')).toBe(false);
	});
});
