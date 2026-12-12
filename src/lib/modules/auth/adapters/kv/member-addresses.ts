import type { MemberAddresses } from '../../ports/member-addresses';
import type { MembershipReader } from '../../ports/membership-directory';

// One KV key per organisation: `org-emails:<organisationId>` → its members' addresses. One write per
// membership change, one read per authenticated agent mail, and the database only on a miss.
//
// KV can take up to 60 s to show a rewrite everywhere, so a removed member's mail can still count as
// theirs for that minute. Accepted in agents stage 4's plan; nothing else depends on it being current.

const key = (organisationId: string) => `org-emails:${organisationId}`;

export function createMemberAddresses(
	kv: KVNamespace,
	members: Pick<MembershipReader, 'listMembers'>
): MemberAddresses {
	async function write(organisationId: string): Promise<readonly string[]> {
		const people = await members.listMembers(organisationId);
		const addresses = [
			...new Set(people.map((member) => member.email.trim().toLowerCase()).filter(Boolean))
		];
		await kv.put(key(organisationId), JSON.stringify(addresses));
		return addresses;
	}

	return {
		async addressesOf(organisationId) {
			const kept = await kv.get<string[]>(key(organisationId), 'json');
			return kept ?? (await write(organisationId));
		},
		async refresh(organisationId) {
			await write(organisationId);
		},
		async forget(organisationId) {
			await kv.delete(key(organisationId));
		}
	};
}
