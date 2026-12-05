// What one attempted execution looked like from outside the executor. This is a presentation shape,
// not a record: it carries the normalized result plus the connection's token schedule either side of
// the call, which is how a page can show that an expired access token was renewed mid-call. It never
// carries credentials -- the executor does not return them, and nothing here reads the vault.

import type { ConnectionSummary } from './connection';
import type { IntegrationFailure } from './integration-result';

export type ConnectionTokenState = Pick<ConnectionSummary, 'status' | 'expiresAt' | 'refreshAfter'>;

export type OperationExecutionReport = {
	connectionId: string;
	operationId: string;
	/** The JSON the operator submitted, echoed so the form can be restored after a full page post. */
	input: string;
	durationMs: number;
	output?: unknown;
	error?: IntegrationFailure;
	before: ConnectionTokenState;
	after: ConnectionTokenState;
	/** True when the executor renewed the access token as part of this call. */
	refreshed: boolean;
};

export function tokenStateOf(connection: ConnectionSummary): ConnectionTokenState {
	return {
		status: connection.status,
		expiresAt: connection.expiresAt,
		refreshAfter: connection.refreshAfter
	};
}

/**
 * A refresh rewrites the connection's expiry and the schedule derived from it, so a change in either
 * is the observable trace of one. Nothing else on the execution path touches these two fields.
 */
export function didRefresh(before: ConnectionTokenState, after: ConnectionTokenState): boolean {
	return before.expiresAt !== after.expiresAt || before.refreshAfter !== after.refreshAfter;
}
