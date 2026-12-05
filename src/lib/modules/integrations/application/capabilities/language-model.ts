import { executeOperation } from '../execute-operation';
import { IntegrationExecutionError } from '../errors';

import type { IntegrationDependencies } from '../dependencies';
import type { GenerationResult, LanguageModel } from '../../ports/language-model';

export type LanguageModelBinding = {
	organizationId: string;
	connectionId: string;
};

// Binds a connection to the `LanguageModel` capability port. The product depends on `LanguageModel`
// and this binding; it never learns whether the connection is OpenRouter or anything else. This is
// the reference for every capability adapter: pick the operation id, run it through the executor,
// translate a failure result into a thrown error.
export function createLanguageModel(
	deps: IntegrationDependencies,
	binding: LanguageModelBinding
): LanguageModel {
	return {
		async generate(input) {
			const result = await executeOperation(deps, {
				organizationId: binding.organizationId,
				connectionId: binding.connectionId,
				operationId: 'chat.complete',
				input
			});
			if (!result.ok) throw new IntegrationExecutionError(result.error);
			return result.value as GenerationResult;
		}
	};
}
