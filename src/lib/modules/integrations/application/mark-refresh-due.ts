import { toConnectionSummary, type ConnectionSummary } from '../domain/connection';
import type { IntegrationConnection } from '../domain/connection';
import type { IntegrationDependencies } from './dependencies';
import type { IntegrationResult } from '../domain/integration-result';

export type MarkRefreshDueInput = {
	organizationId: string;
	connectionId: string;
};

/**
 * Brings a connection's refresh forward to now, so the next execution renews its access token
 * instead of waiting for the vendor's expiry to pass.
 *
 * This exists because the refresh path is otherwise unobservable: vendor access tokens last an hour,
 * and nobody is going to sit on a diagnostics page waiting for one to age out. It rewrites a
 * schedule, never credentials -- the token behind the connection keeps working until the executor
 * replaces it, so a connection cannot be broken by pressing this.
 */
export async function markRefreshDue(
	deps: IntegrationDependencies,
	request: MarkRefreshDueInput
): Promise<IntegrationResult<ConnectionSummary>> {
	let connection: IntegrationConnection | null;
	try {
		connection = await deps.connections.findById(request.organizationId, request.connectionId);
	} catch {
		return fail('unavailable', 'Could not load the connection.', true);
	}
	if (!connection) return fail('invalid-request', 'Unknown connection for this tenant.');
	if (connection.status === 'revoked') {
		return fail('authentication', 'Connection has been revoked.');
	}
	if (!connection.refreshAfter) {
		// API keys and client-credentials connections carry no refresh schedule: the executor mints or
		// sends credentials per call, so there is nothing here to bring forward.
		return fail('invalid-request', 'This connection does not use a refreshable access token.');
	}

	let updated: IntegrationConnection | null;
	try {
		updated = await deps.connections.updateStatus(connection.organizationId, connection.id, {
			status: connection.status,
			refreshAfter: new Date().toISOString()
		});
	} catch {
		return fail('unavailable', 'Could not update the refresh schedule.', true);
	}
	if (!updated) return fail('invalid-request', 'Unknown connection for this tenant.');

	return { ok: true, value: toConnectionSummary(updated) };
}

function fail(
	code: 'authentication' | 'invalid-request' | 'unavailable',
	message: string,
	retryable = false
): IntegrationResult<never> {
	return { ok: false, error: { code, message, retryable } };
}
