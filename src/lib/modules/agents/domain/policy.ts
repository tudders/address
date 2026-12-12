import { actionTools, placeKeyOf, type ActionTool, type ForumVisibility } from './action';
import type { ApprovalReason } from './approval';
import type { HookScope } from './hook';
import type { Trust } from './item';

// ADR 0005 rule 5b: what a turn may do, decided before anything is dispatched. Content can never be
// an action's root cause; a turn that read content is tainted, and a tainted action is bounded by
// tool, destination, and count. What could publish outside the organisation, or reach a place the
// agent never acted on, waits for an admin. A turn a hook started is bounded by the hook's scope too
// (stage 7): outside it is refused, never sent for approval, so a third party cannot fill an admin's
// approval queue.

export const actionRules = { perTurn: 1, tools: actionTools } as const;

export type Gate =
	| { readonly decision: 'run' }
	| { readonly decision: 'approval'; readonly reason: ApprovalReason }
	| {
			readonly decision: 'refused';
			readonly reason: 'content_root' | 'too_many' | 'unknown_tool' | 'no_place' | 'outside_scope';
	  };

export interface GateInput {
	/** The trust of the item the action answers: its root cause. */
	readonly root: Trust;
	/** How many actions the turn proposed. */
	readonly count: number;
	/** The first proposal's tool, as the model named it. */
	readonly tool: string;
	/** `create_forum` only. */
	readonly visibility: ForumVisibility | null;
	readonly tainted: boolean;
	/** A post: whether the place exists in the organisation. Always true for a forum. */
	readonly placeFound: boolean;
	/** A post: whether this agent has completed an action on that place before. */
	readonly knownDestination: boolean;
	/** The hook's scope when the root came through one; null for chat and mail. */
	readonly scope: HookScope | null;
	/** The resolved place for a post (`place:<id>`); null otherwise. */
	readonly place: string | null;
}

export function isActionTool(tool: string): tool is ActionTool {
	return (actionRules.tools as readonly string[]).includes(tool);
}

/** Whether a hook's scope covers the tool, and, for a post, the place. */
function inScope(scope: HookScope, tool: ActionTool, place: string | null): boolean {
	if (!(scope.tools as readonly string[]).includes(tool)) return false;
	if (tool !== 'post') return true;
	return (
		place !== null && scope.places.some((allowed) => placeKeyOf(allowed) === placeKeyOf(place))
	);
}

/**
 * In order: a root that is not an instruction is refused; more than `perTurn` is refused; an
 * unknown tool is refused; a post to no place is refused; a tool or place outside a hook's scope is
 * refused (`outside_scope`); a public forum waits (`public`); a tainted forum, or a tainted post to
 * a place with no completed action, waits (`new_destination`); anything else runs.
 */
export function gateFor(input: GateInput): Gate {
	if (input.root !== 'instruction') return { decision: 'refused', reason: 'content_root' };
	if (input.count > actionRules.perTurn) return { decision: 'refused', reason: 'too_many' };
	if (!isActionTool(input.tool)) return { decision: 'refused', reason: 'unknown_tool' };
	if (input.tool === 'post' && !input.placeFound)
		return { decision: 'refused', reason: 'no_place' };
	if (input.scope && !inScope(input.scope, input.tool, input.place)) {
		return { decision: 'refused', reason: 'outside_scope' };
	}
	if (input.tool === 'create_forum' && input.visibility === 'public') {
		return { decision: 'approval', reason: 'public' };
	}
	if (input.tainted && input.tool === 'create_forum') {
		return { decision: 'approval', reason: 'new_destination' };
	}
	if (input.tainted && input.tool === 'post' && !input.knownDestination) {
		return { decision: 'approval', reason: 'new_destination' };
	}
	return { decision: 'run' };
}

/** The `security` meter's name for a gate decision. */
export function gateResultOf(
	gate: Gate
):
	| 'allowed'
	| 'approval_requested'
	| 'blocked_tainted_policy'
	| 'blocked_content_root'
	| 'blocked_outside_scope' {
	if (gate.decision === 'run') return 'allowed';
	if (gate.decision === 'approval') return 'approval_requested';
	if (gate.reason === 'content_root') return 'blocked_content_root';
	return gate.reason === 'outside_scope' ? 'blocked_outside_scope' : 'blocked_tainted_policy';
}
