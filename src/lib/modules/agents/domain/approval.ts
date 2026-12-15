import type { AgentId } from './agent';
import type { Action, RecordedTool } from './action';
import type { CitedRead } from './recall';

// An approval holds one action until an admin grants or revokes it (agents stage 6, ADR 0005 rule
// 5b). It lives in the agent's home beside the action, shows in the agent's activity, and is
// resolved once: a second identical decision answers with the first, the other decision conflicts.

export const approvalDecisions = ['grant', 'revoke'] as const;
export type ApprovalDecision = (typeof approvalDecisions)[number];

export const approvalStatuses = ['pending', 'granted', 'revoked'] as const;
export type ApprovalStatus = (typeof approvalStatuses)[number];

/** Why an action waits: it publishes outside the organisation, or a tainted turn names a new place. */
export const approvalReasons = ['public', 'new_destination'] as const;
export type ApprovalReason = (typeof approvalReasons)[number];

export interface Approval {
	readonly id: string;
	readonly actionId: string;
	readonly reason: ApprovalReason;
	readonly status: ApprovalStatus;
	readonly requestedAt: Date;
	readonly resolvedBy: `user:${string}` | null;
	readonly resolvedAt: Date | null;
	/** The `grant` or `revoke` receipt. */
	readonly receiptId: string | null;
}

/** An approval as the agent's activity and `GET /api/agents/<id>/approvals` show it. */
export interface ApprovalView {
	readonly id: string;
	readonly status: ApprovalStatus;
	readonly reason: ApprovalReason;
	readonly tainted: boolean;
	readonly action: {
		readonly id: string;
		readonly tool: RecordedTool;
		readonly summary: string;
		readonly destination: string | null;
		readonly initiator: string;
		/** The reads the action's turn used (recall R2, decision 7): what an admin weighs it on. */
		readonly cites: readonly CitedRead[];
	};
	readonly requestedAt: Date;
	readonly resolvedBy: string | null;
	readonly resolvedAt: Date | null;
}

/** What an admin's decision resolves to: the approval and its action, after the change. */
export interface Resolved {
	readonly approval: Approval;
	readonly action: Action;
	/** Whether this call made the decision; false for the same decision asked again. */
	readonly fresh: boolean;
}

export function isApprovalDecision(value: unknown): value is ApprovalDecision {
	return value === 'grant' || value === 'revoke';
}

export function isApprovalStatus(value: unknown): value is ApprovalStatus {
	return typeof value === 'string' && (approvalStatuses as readonly string[]).includes(value);
}

/** The status a decision moves a pending approval to. */
export function statusAfter(decision: ApprovalDecision): ApprovalStatus {
	return decision === 'grant' ? 'granted' : 'revoked';
}

/** The receipt target for one approval in an agent's home. */
export function approvalTarget(agentId: AgentId, approvalId: string): string {
	return `agent:${agentId}/approval/${approvalId}`;
}

/** Why it waits, in words for the people who see it. */
export function approvalReasonText(reason: ApprovalReason): string {
	return reason === 'public' ? 'public' : 'new destination';
}
