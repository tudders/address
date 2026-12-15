import type { AgentId } from './agent';
import type { Verb } from './receipt';
import type { CitedRead } from './recall';

// An action is one side effect a turn proposed (agents stage 6): create a forum, or post in one. The
// home records it before anything happens, with an id it allocates and the hash of the agreed input,
// so every later attempt names the same action and the place can answer a retry with its first
// result (ADR 0005 rule 5b; plan decision 5).

export const actionTools = ['create_forum', 'post'] as const;
export type ActionTool = (typeof actionTools)[number];

/**
 * What the action table records as its tool. A proposal naming any other tool is recorded as
 * `unknown`, refused, never run; the name the model used is not kept.
 */
export type RecordedTool = ActionTool | 'unknown';

export const actionStatuses = [
	'awaiting_approval',
	'ready',
	'completed',
	'refused',
	'failed'
] as const;
export type ActionStatus = (typeof actionStatuses)[number];

export const forumVisibilities = ['organisation', 'public'] as const;
export type ForumVisibility = (typeof forumVisibilities)[number];

/** `place:<placeId>`, as the places module names a place. */
export type PlaceKey = `place:${string}`;

/**
 * The agreed input, canonical, and what its hash covers. A forum's place id is not in it: the
 * destination carries that, so the hash of "Create Allotment Swap" is the same on every attempt.
 */
export type ActionInput =
	| { readonly tool: 'create_forum'; readonly title: string; readonly visibility: ForumVisibility }
	| {
			readonly tool: 'post';
			/** Null only for a refused post that named no place in the organisation (`no_place`). */
			readonly placeId: string | null;
			readonly threadId: string | null;
			readonly title: string | null;
			readonly body: string;
	  }
	| { readonly tool: 'unknown' };

/** What the place answered, recorded once the action completes. */
export type ActionResult =
	| { readonly kind: 'created'; readonly placeId: string; readonly placeReceiptId: string }
	| { readonly kind: 'reused'; readonly placeId: string }
	| {
			readonly kind: 'posted';
			readonly placeId: string;
			readonly threadId: string;
			readonly postId: string;
			readonly placeReceiptId: string;
	  };

export const actionReasons = [
	'content_root',
	'too_many',
	'unknown_tool',
	'approval_revoked',
	'initiator_left',
	'approver_lost',
	'conflict',
	'no_place',
	'outside_scope',
	'hook_revoked'
] as const;
export type ActionReason = (typeof actionReasons)[number];

export interface Action {
	readonly id: string;
	/** The instruction being answered. */
	readonly messageId: string;
	/**
	 * Who asked: the root's author. A member (`user:`), a member's address (`person:`, owner mail),
	 * or a hook (`hook:`, stage 7). Never changed.
	 */
	readonly initiator: `user:${string}` | `person:${string}` | `hook:${string}`;
	readonly tool: RecordedTool;
	/**
	 * Where it acts. Allocated by the home for `create_forum`, so every attempt names one place. Null
	 * only for an action refused before it named a place (`unknown_tool`, `no_place`).
	 */
	readonly destination: PlaceKey | null;
	readonly visibility: ForumVisibility | null;
	readonly input: ActionInput;
	readonly inputHash: string;
	readonly tainted: boolean;
	readonly status: ActionStatus;
	readonly reason: ActionReason | null;
	readonly result: ActionResult | null;
	/** The completion receipt (or, for a revoked action, the `revoke` receipt). */
	readonly receiptId: string | null;
	readonly createdAt: Date;
	readonly updatedAt: Date;
	/**
	 * The reads its turn used (recall R2, decision 7): newest first, ≤ `turnToolRules.citesPerAction`,
	 * [] for none. Not covered by `inputHash`.
	 */
	readonly cites: readonly CitedRead[];
}

/** Ends an action, once: what the consumer reports to `complete`. */
export type ActionOutcome =
	| { readonly ok: true; readonly result: ActionResult }
	| { readonly ok: false; readonly reason: ActionReason; readonly failed?: boolean };

/**
 * What a ready action asks the place to do, typed for dispatch. Null when the action is not one to
 * dispatch (not `ready`, or refused before it had a destination).
 */
export type Dispatch =
	| {
			readonly tool: 'create_forum';
			readonly actionId: string;
			readonly inputHash: string;
			readonly placeId: string;
			readonly title: string;
			readonly visibility: ForumVisibility;
	  }
	| {
			readonly tool: 'post';
			readonly actionId: string;
			readonly inputHash: string;
			readonly placeId: string;
			readonly threadId: string | null;
			readonly title: string | null;
			readonly body: string;
	  };

export function placeKeyOf(placeId: string): PlaceKey {
	return placeId.startsWith('place:') ? (placeId as PlaceKey) : `place:${placeId}`;
}

export function placeIdOf(key: string): string {
	return key.startsWith('place:') ? key.slice('place:'.length) : key;
}

export function dispatchOf(action: Action): Dispatch | null {
	if (action.status !== 'ready' || !action.destination) return null;
	const placeId = placeIdOf(action.destination);
	const { input } = action;
	if (input.tool === 'create_forum') {
		return {
			tool: 'create_forum',
			actionId: action.id,
			inputHash: action.inputHash,
			placeId,
			title: input.title,
			visibility: input.visibility
		};
	}
	if (input.tool === 'post' && input.placeId) {
		return {
			tool: 'post',
			actionId: action.id,
			inputHash: action.inputHash,
			placeId: input.placeId,
			threadId: input.threadId,
			title: input.title,
			body: input.body
		};
	}
	return null;
}

/**
 * The canonical JSON of an input: fixed key order, so the same input always hashes the same. What
 * the hash covers (tool, destination, visibility, title, body) is in the vocabulary.
 */
export function canonicalInput(input: ActionInput): string {
	switch (input.tool) {
		case 'create_forum':
			return JSON.stringify({
				tool: input.tool,
				title: input.title,
				visibility: input.visibility
			});
		case 'post':
			return JSON.stringify({
				tool: input.tool,
				placeId: input.placeId,
				threadId: input.threadId,
				title: input.title,
				body: input.body
			});
		default:
			return JSON.stringify({ tool: 'unknown' });
	}
}

/** The verb and target of an action's receipts, in the home and at the place. */
export function receiptOf(
	action: Pick<Action, 'tool' | 'destination'>,
	result: ActionResult | null,
	agentId: AgentId
): { verb: Verb; target: string } {
	if (result?.kind === 'reused') return { verb: 'find', target: placeKeyOf(result.placeId) };
	if (result?.kind === 'created') return { verb: 'create', target: placeKeyOf(result.placeId) };
	if (result?.kind === 'posted') {
		return { verb: 'post', target: `${placeKeyOf(result.placeId)}/post/${result.postId}` };
	}
	if (action.tool === 'create_forum') {
		return { verb: 'create', target: action.destination ?? `agent:${agentId}` };
	}
	if (action.tool === 'post')
		return { verb: 'post', target: action.destination ?? `agent:${agentId}` };
	return { verb: 'invoke', target: `agent:${agentId}` };
}

/** Why an action did not happen, in words for the owner. `name` is the agent's. */
export function actionReasonText(reason: ActionReason, name: string): string {
	switch (reason) {
		case 'content_root':
			return 'Only a message from a member can ask for an action.';
		case 'too_many':
			return 'One action per message for now.';
		case 'unknown_tool':
			return `${name} can't do that yet.`;
		case 'approval_revoked':
			return 'An admin declined this.';
		case 'initiator_left':
			return 'The person who asked is no longer a member of this organisation.';
		case 'approver_lost':
			return 'The admin who approved this no longer can.';
		case 'conflict':
			return 'This action was already done with different details.';
		case 'no_place':
			return 'There is no place with that name here.';
		case 'outside_scope':
			return 'That is outside what this webhook may ask for.';
		case 'hook_revoked':
			return 'The webhook that asked for this was revoked.';
	}
}

/** One line saying what the action would do, for the approval list. */
export function actionSummary(action: Pick<Action, 'input' | 'destination'>): string {
	const { input } = action;
	if (input.tool === 'create_forum') {
		return input.visibility === 'public'
			? `Create the public forum ${input.title}`
			: `Create the forum ${input.title}`;
	}
	if (input.tool === 'post') {
		const where = action.destination ?? 'an unknown place';
		return input.threadId ? `Reply in ${where}` : `Post in ${where}`;
	}
	return 'An action this agent cannot take';
}
