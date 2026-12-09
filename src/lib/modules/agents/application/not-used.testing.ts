import type { AgentHomes } from '../ports/agent-homes';
import type { MailRoutes } from '../ports/mail-routes';

// For tests only: the parts of a fake home, and of the mail routes, that a use case never touches.
const notUsed = async (): Promise<never> => {
	throw new Error('Not used by this use case.');
};

export const inboxNotUsed: Pick<
	AgentHomes,
	| 'arrive'
	| 'inbox'
	| 'item'
	| 'hookSecret'
	| 'rotateHookSecret'
	| 'issueAddress'
	| 'addresses'
	| 'address'
	| 'revokeAddress'
> = {
	arrive: notUsed,
	inbox: notUsed,
	item: notUsed,
	hookSecret: notUsed,
	rotateHookSecret: notUsed,
	issueAddress: notUsed,
	addresses: notUsed,
	address: notUsed,
	revokeAddress: notUsed
};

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
