import type { Turns } from '../../ports/turns';

// Where turns go when the home has no turns Queue: under `bun run dev`, the home runs in a separate
// runtime Worker that no Queue is bound to (stage 6, plan decision 12). Nothing there can call a
// model, so a message fails at once and says why. It replaced stage 2's placeholder, which answered
// "received" and made an agent that never thought look like one that had (Sam, 2026-12-14).
//
// No model runs here, so no turn proposes an action and none is ever granted: `act` has nothing to
// receive.
export const unqueuedReason =
	'Not answered: bun run dev runs no agent turns. Use bun run preview to talk to the agent.';

export const unqueuedTurns: Turns = {
	begin: async () => ({ kind: 'failed', reason: unqueuedReason }),
	act: async () => {}
};
