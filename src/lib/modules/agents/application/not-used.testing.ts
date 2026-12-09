import type { AgentHomes } from '../ports/agent-homes';

// For tests only: the inbox half of a fake home, for use cases that never touch the inbox.
const notUsed = async (): Promise<never> => {
	throw new Error('Not used by this use case.');
};

export const inboxNotUsed: Pick<
	AgentHomes,
	'arrive' | 'inbox' | 'item' | 'hookSecret' | 'rotateHookSecret'
> = {
	arrive: notUsed,
	inbox: notUsed,
	item: notUsed,
	hookSecret: notUsed,
	rotateHookSecret: notUsed
};
