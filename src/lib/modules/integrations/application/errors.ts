import type { IntegrationFailure } from '../domain/integration-result';

// Typed capability mode wants a thrown error, not a result envelope, so a `LanguageModel.generate`
// call reads like an ordinary async call. This wraps the normalized failure the executor produced so
// the failure code and retryability survive the boundary.
export class IntegrationExecutionError extends Error {
	constructor(readonly failure: IntegrationFailure) {
		super(failure.message);
		this.name = 'IntegrationExecutionError';
	}
}
