import { createValidator } from '$lib/shared/validation';

import { needsRefresh, refreshCredentials } from './refresh-credentials';
import type { IntegrationDependencies } from './dependencies';
import type { IntegrationConnection } from '../ports/connection-repository';
import type { IntegrationFailure, IntegrationResult } from '../domain/integration-result';

export type ExecuteOperationInput = {
	organizationId: string;
	connectionId: string;
	operationId: string;
	input: unknown;
	/**
	 * Correlation id for the delivery layer. It is written to the execution record and travels with
	 * queue jobs so a retry can be deduplicated where the payload lives. The synchronous executor does
	 * not replay a previous result: that would mean retaining payloads, which is product policy rather
	 * than kernel behaviour.
	 */
	idempotencyKey?: string;
	traceId?: string;
	signal?: AbortSignal;
	/**
	 * Provisional deltas of the operation's `streams` field, as they arrive (agents stage 8). Called
	 * only for an operation that declares one. Discard what it was given unless the result is ok:
	 * only the validated whole output is a result.
	 */
	onPartial?: (delta: string) => void;
};

function fail(
	code: IntegrationFailure['code'],
	message: string,
	retryable = false
): IntegrationResult<never> {
	return { ok: false, error: { code, message, retryable } };
}

/**
 * The one path from a connection id to a provider call. It authorizes the tenant, loads the
 * connection, validates input against the operation schema, resolves credentials just-in-time, runs
 * the provider handler, validates the output, records metadata, and returns a normalized result.
 * Callers supply a `connectionId`, never credentials or a vendor client.
 *
 * Every failure leaves here as an `IntegrationResult`. Nothing throws: a vault that cannot resolve a
 * ref, an unregistered provider id, and a handler that throws instead of returning are all mapped to
 * a failure code, so a caller never has to choose between checking `result.ok` and catching.
 *
 * Both consumption modes go through here: typed capability adapters call it with a fixed
 * `operationId`, and dynamic callers pass an `operationId` chosen at runtime.
 *
 * A streaming operation (one that declares `streams`) changes none of this. The caller's
 * `onPartial` sees provisional text while the handler runs; the whole output is still validated,
 * and must equal the text that was streamed.
 */
export async function executeOperation(
	deps: IntegrationDependencies,
	request: ExecuteOperationInput
): Promise<IntegrationResult<unknown>> {
	const startedAt = new Date().toISOString();
	const startedAtMs = Date.now();

	let connection: IntegrationConnection | null;
	try {
		connection = await deps.connections.findById(request.organizationId, request.connectionId);
	} catch {
		return fail('unavailable', 'Could not load the connection.', true);
	}
	// No connection means nothing to attribute an execution to, so this path records nothing.
	if (!connection) return fail('invalid-request', 'Unknown connection for this tenant.');

	const result = await runOperation(deps, request, connection);
	await recordExecution(deps, request, connection, result, startedAt, Date.now() - startedAtMs);
	return result;
}

async function runOperation(
	deps: IntegrationDependencies,
	request: ExecuteOperationInput,
	connection: IntegrationConnection
): Promise<IntegrationResult<unknown>> {
	if (connection.status === 'revoked')
		return fail('authentication', 'Connection has been revoked.');

	let provider;
	try {
		provider = await deps.loadProvider(connection.providerId);
	} catch {
		// A stored connection pointing at a provider the registry no longer serves is a deployment
		// problem, not something the caller can fix by retrying with different input.
		return fail('provider-error', `Provider ${connection.providerId} could not be loaded.`);
	}

	// An OAuth access token that is expired or about to expire is renewed here, before the call, so a
	// connection made an hour ago still works. Everything else -- API keys, client-credentials -- has
	// no `refreshAfter` and skips this untouched.
	let active = connection;
	if (needsRefresh(connection)) {
		const refreshed = await refreshCredentials(deps, provider, connection, request.signal);
		if (!refreshed.ok) return refreshed;
		active = refreshed.value.connection;
	} else if (connection.status !== 'active') {
		return fail('authentication', 'Connection needs to be reconnected.');
	}

	const operation = provider.manifest.operations.find((entry) => entry.id === request.operationId);
	if (!operation) return fail('invalid-request', `Unknown operation: ${request.operationId}`);

	const handler = provider.operations[request.operationId];
	if (!handler)
		return fail('provider-error', `Provider has no handler for ${request.operationId}.`);

	const inputCheck = createValidator(operation.input).parse(request.input);
	if (!inputCheck.ok) return fail('invalid-request', inputCheck.message);

	// Resolve and hold credentials only for this call; they are never returned to the caller or logged.
	// A vault miss (rotated ref, partial delete, failed decrypt) is an auth failure, and its message is
	// fixed so nothing about the stored material reaches the caller.
	let credentials: Readonly<Record<string, string>>;
	try {
		// `active`, not `connection`: a refresh above rewrote the ref, and the old one is already gone.
		credentials = await deps.credentials.resolve(active.credentialRef);
	} catch {
		return fail('authentication', 'Could not resolve credentials for this connection.');
	}

	// Partials are for an operation that declared a streaming field, and a caller that asked. The
	// executor keeps its own copy of what it passed on, to hold the whole output to it afterwards.
	const listener = operation.streams ? request.onPartial : undefined;
	let streamed: string | null = null;
	let answered = false;
	const onPartial = listener
		? (delta: string) => {
				// Nothing is provisional once the handler has answered: a late delta is dropped.
				if (answered || typeof delta !== 'string') return;
				streamed = (streamed ?? '') + delta;
				try {
					listener(delta);
				} catch {
					// A listener's fault is not the provider's, and must not fail a call already paid for.
				}
			}
		: undefined;

	let result: IntegrationResult<unknown>;
	try {
		result = await handler(
			{
				organizationId: request.organizationId,
				connectionId: request.connectionId,
				credentials,
				signal: request.signal,
				...(onPartial ? { onPartial } : {})
			},
			inputCheck.value
		);
	} catch (error) {
		answered = true;
		// Providers are expected to map their own failures, but the runtime cannot depend on every
		// provider getting that right.
		return fail(
			'provider-error',
			error instanceof Error ? error.message : 'Provider threw a non-Error value.'
		);
	}
	answered = true;
	if (!result.ok) return result;

	const outputCheck = createValidator(operation.output).parse(result.value);
	if (!outputCheck.ok) {
		return fail(
			'provider-error',
			`Provider returned output that failed its schema: ${outputCheck.message}`
		);
	}

	// What the caller was shown must be what the provider finally answered. A whole output that
	// disagrees with its own stream is a failure, never a result with a different preview.
	if (operation.streams && streamed !== null) {
		const whole = (outputCheck.value as Record<string, unknown>)[operation.streams];
		if (whole !== streamed) return fail('provider-error', 'The stream did not match the result.');
	}

	return { ok: true, value: outputCheck.value };
}

async function recordExecution(
	deps: IntegrationDependencies,
	request: ExecuteOperationInput,
	connection: IntegrationConnection,
	result: IntegrationResult<unknown>,
	startedAt: string,
	durationMs: number
): Promise<void> {
	if (!deps.executions) return;
	try {
		await deps.executions.record({
			organizationId: request.organizationId,
			connectionId: connection.id,
			providerId: connection.providerId,
			operationId: request.operationId,
			idempotencyKey: request.idempotencyKey ?? null,
			traceId: request.traceId ?? null,
			outcome: result.ok ? 'success' : 'failure',
			failureCode: result.ok ? null : result.error.code,
			startedAt,
			durationMs
		});
	} catch {
		// A metadata write must never turn a completed execution into a failure, so a recorder outage
		// is swallowed here. Durable recording belongs behind a queue-backed adapter.
	}
}
