export type IntegrationJob = {
	jobId: string;
	organizationId: string;
	connectionId: string;
	providerId: string;
	operationId: string;
	idempotencyKey: string;
	traceId: string;
	input: unknown;
	attempt: number;
};

export type IntegrationJobReceipt = {
	jobId: string;
	acceptedAt: string;
};

export interface IntegrationJobDispatcher {
	dispatch(job: IntegrationJob): Promise<IntegrationJobReceipt>;
}
