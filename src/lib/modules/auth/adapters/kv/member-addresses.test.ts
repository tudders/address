import { describe, expect, it } from 'vitest';

import { createMemberAddresses, nonMemberTtlSeconds } from './member-addresses';

function memoryKv() {
	const values = new Map<string, { value: string; ttl?: number }>();
	const kv = {
		async get(name: string) {
			return values.get(name)?.value ?? null;
		},
		async put(name: string, value: string, options: { expirationTtl?: number } = {}) {
			values.set(name, { value, ttl: options.expirationTtl });
		},
		async delete(name: string) {
			values.delete(name);
		},
		async list({ prefix }: { prefix: string }) {
			return {
				keys: [...values.keys()]
					.filter((name) => name.startsWith(prefix))
					.map((name) => ({ name })),
				list_complete: true
			};
		}
	};
	return { kv: kv as unknown as KVNamespace, values };
}

function membership(verified: readonly string[]) {
	const asked: string[] = [];
	return {
		asked,
		reader: {
			async isVerifiedMember(organisationId: string, email: string) {
				asked.push(`${organisationId}:${email}`);
				return organisationId === 'org-1' && verified.includes(email);
			}
		}
	};
}

describe('member addresses', () => {
	it('asks the database once per address, then answers from its own key', async () => {
		const { kv, values } = memoryKv();
		const { asked, reader } = membership(['sam@example.org']);
		const addresses = createMemberAddresses(kv, reader);

		expect(await addresses.isMember('org-1', 'Sam@Example.org')).toBe(true);
		expect(await addresses.isMember('org-1', 'sam@example.org')).toBe(true);
		expect(asked).toEqual(['org-1:sam@example.org']);
		expect(values.get('org-member:org-1:sam@example.org')).toEqual({ value: '1', ttl: undefined });
	});

	it('keeps a non-member answer for a day only', async () => {
		const { kv, values } = memoryKv();
		const addresses = createMemberAddresses(kv, membership([]).reader);
		expect(await addresses.isMember('org-1', 'stranger@example.org')).toBe(false);
		expect(values.get('org-member:org-1:stranger@example.org')).toEqual({
			value: '0',
			ttl: nonMemberTtlSeconds
		});
	});

	it('reads afresh after someone joins or leaves', async () => {
		const { kv } = memoryKv();
		const verified: string[] = [];
		const addresses = createMemberAddresses(kv, membership(verified).reader);
		expect(await addresses.isMember('org-1', 'ana@example.org')).toBe(false);

		verified.push('ana@example.org');
		await addresses.changed('org-1', 'ana@example.org');
		expect(await addresses.isMember('org-1', 'ana@example.org')).toBe(true);

		verified.pop();
		await addresses.changed('org-1', 'ana@example.org');
		expect(await addresses.isMember('org-1', 'ana@example.org')).toBe(false);
	});

	it("forgets only that organisation's addresses", async () => {
		const { kv, values } = memoryKv();
		const addresses = createMemberAddresses(kv, membership(['sam@example.org']).reader);
		await addresses.isMember('org-1', 'sam@example.org');
		await addresses.isMember('org-10', 'sam@example.org');
		await addresses.forget('org-1');
		expect([...values.keys()]).toEqual(['org-member:org-10:sam@example.org']);
	});
});
