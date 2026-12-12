import type { MemberAddresses } from '../../ports/member-addresses';
import type { MembershipReader } from '../../ports/membership-directory';

// One KV key per organisation and address: `org-member:<organisationId>:<email>` → `1` for a
// verified member, `0` for anyone else. A miss reads one membership row and keeps the answer, a
// non-member's for a day only. A membership change deletes the person's key; the next ask reads the
// truth. No roster is ever read or written, and two changes never race on one key.
//
// KV can take up to 60 s to show a deletion everywhere, so a removed member's mail can still count
// as theirs for that minute. Accepted in agents stage 4's plan; nothing else depends on it.

const prefix = (organisationId: string) => `org-member:${organisationId}:`;
const keyOf = (organisationId: string, email: string) =>
	`${prefix(organisationId)}${email.trim().toLowerCase()}`;

/** How long a "not a member" answer is kept. Joining deletes it sooner. */
export const nonMemberTtlSeconds = 24 * 60 * 60;

export function createMemberAddresses(
	kv: KVNamespace,
	members: Pick<MembershipReader, 'isVerifiedMember'>
): MemberAddresses {
	return {
		async isMember(organisationId, email) {
			const key = keyOf(organisationId, email);
			const kept = await kv.get(key);
			if (kept !== null) return kept === '1';
			const member = await members.isVerifiedMember(organisationId, email.trim().toLowerCase());
			await kv.put(key, member ? '1' : '0', member ? {} : { expirationTtl: nonMemberTtlSeconds });
			return member;
		},
		async changed(organisationId, email) {
			await kv.delete(keyOf(organisationId, email));
		},
		async forget(organisationId) {
			let cursor: string | undefined;
			do {
				const page = await kv.list({ prefix: prefix(organisationId), cursor });
				await Promise.all(page.keys.map((entry) => kv.delete(entry.name)));
				cursor = page.list_complete ? undefined : page.cursor;
			} while (cursor);
		}
	};
}
