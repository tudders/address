import { AgentNotFoundError } from '../domain/errors';
import type { AgentDirectory } from '../ports/agent-directory';
import type { AgentHomes, HomeKey } from '../ports/agent-homes';
import type { MailRoutes } from '../ports/mail-routes';

// For tests only: the parts of a fake home, and of the mail routes, that a use case never touches.
const notUsed = async (): Promise<never> => {
	throw new Error('Not used by this use case.');
};

export const inboxNotUsed: Pick<
	AgentHomes,
	| 'arrive'
	| 'receiveHook'
	| 'inbox'
	| 'item'
	| 'issueHook'
	| 'hooks'
	| 'revokeHook'
	| 'legacyHook'
	| 'issueAddress'
	| 'addresses'
	| 'admit'
	| 'revokeAddress'
	| 'approvals'
	| 'resolveApproval'
	| 'birthOf'
	| 'latest'
	| 'opening'
	| 'live'
	| 'dropViewer'
	| 'recallStatus'
	| 'changeRecall'
	| 'loadRecallFixture'
> = {
	arrive: notUsed,
	receiveHook: notUsed,
	inbox: notUsed,
	item: notUsed,
	issueHook: notUsed,
	hooks: notUsed,
	revokeHook: notUsed,
	legacyHook: notUsed,
	issueAddress: notUsed,
	addresses: notUsed,
	admit: notUsed,
	revokeAddress: notUsed,
	approvals: notUsed,
	resolveApproval: notUsed,
	birthOf: notUsed,
	// Live chat's reads and sockets (stage 8): no use case here opens a socket or a history page.
	latest: notUsed,
	opening: notUsed,
	live: notUsed,
	dropViewer: notUsed,
	// Recall R2's settings and test fixture: no use case here reads them.
	recallStatus: notUsed,
	changeRecall: notUsed,
	loadRecallFixture: notUsed
};

/**
 * A directory that fails the test if an agent path reads it (stage 4: the home checks ownership).
 * Birth and listing are the only calls allowed to reach it, and a test that wants them overrides
 * them.
 */
export const directoryNotRead: AgentDirectory = {
	register: notUsed,
	release: notUsed,
	listForOrganisation: notUsed,
	firstInOrganisation: notUsed,
	findInOrganisation: notUsed,
	findById: notUsed,
	findByBirthKey: notUsed,
	project: notUsed
};

/**
 * What a real home does before answering an owner-scoped call: refuse, as not found, any key that is
 * not this agent in its owner's organisation.
 */
export function ownerCheck(owner: { agentId: string; organizationId: string }) {
	return (key: HomeKey): void => {
		if (key.agentId !== owner.agentId || key.organizationId !== owner.organizationId) {
			throw new AgentNotFoundError();
		}
	};
}

export const routesNotUsed: MailRoutes = { put: notUsed, find: notUsed };

/** Ids that never collide in a test and read well in its assertions. */
export function testIds() {
	let next = 0;
	return {
		newAgentId: () => `agent-${++next}`,
		newId: () => `id-${++next}`,
		newLocalPart: (name: string) => `${name.toLowerCase()}.${String(++next).padStart(16, '0')}`
	};
}
