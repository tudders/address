import type { Turns } from '../../ports/turns';

// Stage 2's stand-in for thinking: every message is answered "received" at once, with no model call.
// It proves the round trip (stored, receipted, answered with a caused receipt, seen by polling).
// A test fake only: the app never picks it. Under `bun run dev`, with no Queue, `AgentHome` uses
// `unqueuedTurns`, which fails a message saying why rather than faking an answer.
export const placeholderReply = 'received';

export const placeholderTurns: Turns = {
	begin: async () => ({ kind: 'answered', body: placeholderReply }),
	act: async () => {}
};
