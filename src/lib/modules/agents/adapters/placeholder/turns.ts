import type { Turns } from '../../ports/turns';

// Stage 2's stand-in for thinking: every message is answered "received" at once, with no model call.
// It proves the round trip (stored, receipted, answered with a caused receipt, seen by polling).
// `AgentHome` still picks it under `bun run dev`, where the home runs in a separate runtime Worker
// with no Queue (stage 6, plan decision 12). No turn proposes an action here, so nothing is ever
// granted; a granted action handed to it is dropped.
export const placeholderReply = 'received';

export const placeholderTurns: Turns = {
	begin: async () => ({ kind: 'answered', body: placeholderReply }),
	act: async () => {}
};
