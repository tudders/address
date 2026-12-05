import type { IntegrationCapabilityId } from './integration-capability';
import type { IntegrationManifest } from './integration-manifest';
import type { JsonSchema } from './integration-operation';

// Browser-safe flattening of manifests into a catalog of operations. The control-plane UI and dynamic
// callers use this to list what a provider can do without loading any provider implementation.

export type CatalogedOperation = {
	providerId: string;
	operationId: string;
	capability: IntegrationCapabilityId;
	summary: string;
	input: JsonSchema;
	output: JsonSchema;
};

export function catalogOperations(
	manifests: readonly IntegrationManifest[]
): readonly CatalogedOperation[] {
	return manifests.flatMap((manifest) =>
		manifest.operations.map((operation) => ({
			providerId: manifest.id,
			operationId: operation.id,
			capability: operation.capability,
			summary: operation.summary,
			input: operation.input,
			output: operation.output
		}))
	);
}
