import type { IntegrationFailure } from '../domain/integration-result';

// Metadata-only record of one execution attempt. It deliberately carries no input or output payload:
// retention is product policy, not kernel behaviour, so the kernel records what happened and never
// what was sent. `idempotencyKey` and `traceId` are stored so a delivery layer can correlate a retry
// with the attempt that preceded it.
//
// A production adapter writes these to D1; the in-memory adapter is for tests and local development.

export type ExecutionOutcome = 'success' | 'failure';

export type ExecutionRecord = {
	organizationId: string;
	connectionId: string;
	providerId: string;
	operationId: string;
	idempotencyKey: string | null;
	traceId: string | null;
	outcome: ExecutionOutcome;
	failureCode: IntegrationFailure['code'] | null;
	startedAt: string;
	durationMs: number;
};

export interface ExecutionRecorder {
	record(entry: ExecutionRecord): Promise<void>;
}
