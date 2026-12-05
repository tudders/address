import { getDb } from '$lib/platform/database/client';
import * as schema from './schema';
import type { ExecutionRecorder } from '../../ports/execution-recorder';

// Append-only execution metadata. Nothing here is read back by the kernel: it exists so an operator
// can answer "what ran, for whom, and did it work" without the kernel retaining payloads.
export function createExecutionRecorder(d1: D1Database): ExecutionRecorder {
	const db = getDb(d1, schema);

	return {
		async record(entry) {
			await db.insert(schema.integrationExecution).values({
				organizationId: entry.organizationId,
				connectionId: entry.connectionId,
				providerId: entry.providerId,
				operationId: entry.operationId,
				idempotencyKey: entry.idempotencyKey,
				traceId: entry.traceId,
				outcome: entry.outcome,
				failureCode: entry.failureCode,
				startedAt: entry.startedAt,
				durationMs: entry.durationMs
			});
		}
	};
}
