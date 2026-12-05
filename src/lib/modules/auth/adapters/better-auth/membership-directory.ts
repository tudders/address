// Implements the membership *writes* against Better Auth's organisation endpoints. Every call carries
// the caller's headers, so the plugin resolves the active organisation from the session rather than
// from anything the request body could claim (docs/architecture/database.md, rules 21 and 30).
//
// The reads used to live here too and no longer do — see `adapters/d1/membership-reader.ts` for why.
// Short version: each endpoint re-established identity before answering, and `listMembers` ran a
// `count(*)` to fill in a total nothing renders.

import type { OrganisationRole } from '../../domain/role';
import type { MembershipDirectory } from '../../ports/membership-directory';
import type { Auth } from './create-auth';

export function createMembershipDirectory(auth: Auth, headers: Headers): MembershipDirectory {
	return {
		async invite(email: string, role: OrganisationRole): Promise<void> {
			await auth.api.createInvitation({ headers, body: { email, role } });
		},

		async cancelInvitation(invitationId: string): Promise<void> {
			await auth.api.cancelInvitation({ headers, body: { invitationId } });
		},

		async changeRole(memberId: string, role: OrganisationRole): Promise<void> {
			await auth.api.updateMemberRole({ headers, body: { memberId, role } });
		},

		async removeMember(memberId: string): Promise<void> {
			await auth.api.removeMember({ headers, body: { memberIdOrEmail: memberId } });
		}
	};
}
