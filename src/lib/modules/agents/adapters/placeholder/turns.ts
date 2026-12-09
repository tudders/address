import type { Turns } from '../../ports/turns';

// Stage 2's stand-in for thinking: every message is answered "received" at once, with no model call.
// It proves the round trip (stored, receipted, answered with a caused receipt, seen by polling)
// before step 4 replaces it with a Queue and a model on the owner's key. `AgentHome` picks it.
export const placeholderReply = 'received';

export const placeholderTurns: Turns = {
	begin: async () => ({ kind: 'answered', body: placeholderReply })
};
