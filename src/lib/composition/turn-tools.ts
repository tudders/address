// The turn's tool executor (recall R2, `features/agents/recall/docs/r2-contracts.md`, seam 5;
// workstream C). `turns.ts` hands `onToolCalls` to `think` and, when the thought returns, reads what
// the run gathered: the one action it stopped on, whether anything it read was outside content, the
// reads the action cites, the recall summary for the reply, and the meter points.
//
// Per step, in the calls' order: an action call that is the step's only one and valid stops the
// loop (its sibling calls are not run); two action calls are each answered `one_action_only`; every
// other call counts against `turnToolRules.recallCalls` (invalid ones too) and past it is answered
// `limit_reached`; recall tools when `context.recall.offered` is false are `not_allowed`; a recall
// call is `homes.recall`; `read_thread` reads through `places` and always taints. The step answers
// `{ kind: 'continue', results, last }`, `last` once the 12 calls are spent.

import type { CitedRead, Proposal, TurnContext, TurnRecall } from '$lib/modules/agents/server';
import type { StepInfo, ToolCall, ToolStep } from '$lib/modules/thinking/server';
import type { RecallPoint } from './meters';
import type { TurnPorts } from './turns';

export interface TurnToolRun {
	/** For `ThinkInput.onToolCalls`. */
	onToolCalls(calls: readonly ToolCall[], step: StepInfo): Promise<ToolStep>;
	/** The action the loop stopped on, if any. */
	readonly proposal: Proposal | null;
	/** Anything the run read was outside content: a content piece, or a thread. */
	readonly tainted: boolean;
	/** Pointers written this turn, then pointers `reads` or `cause` returned, newest first, ≤ 8. */
	readonly cites: readonly CitedRead[];
	readonly summary: TurnRecall;
	/** For the meters: one per recall call and per pointer written. */
	readonly points: readonly RecallPoint[];
}

export const createTurnToolRun: (input: {
	readonly ports: Pick<TurnPorts, 'homes' | 'places' | 'now'>;
	readonly context: TurnContext;
}) => TurnToolRun = () => {
	throw new Error('R2: not built (workstream C)');
};
