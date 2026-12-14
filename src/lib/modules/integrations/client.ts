// Browser-safe catalog surface. Routes and UI import only manifest metadata and operation schemas
// from here; provider implementations, credentials, and the executor live in server.ts.
export type { IntegrationManifest, IntegrationAuth } from './domain/integration-manifest';
export type { IntegrationOperation, JsonSchema } from './domain/integration-operation';
export type { IntegrationCapabilityId } from './domain/integration-capability';
export { INTEGRATION_CAPABILITIES } from './domain/integration-capability';
export { catalogOperations, type CatalogedOperation } from './domain/operation-catalog';
export {
	canExecute,
	needsAttention,
	integrationConnectionStatuses,
	type ConnectionSummary,
	type IntegrationConnectionStatus
} from './domain/connection';
export {
	didRefresh,
	tokenStateOf,
	type ConnectionTokenState,
	type OperationExecutionReport
} from './domain/execution-report';
// Type-only, so no application code reaches the browser bundle: the page needs the shape of an
// operation it is offering to run, and there is no reason to declare it twice.
export type { AvailableOperation } from './application/list-available-operations';
export { isDirectCredentialAuth, requiredCredentialFields } from './domain/credential-fields';
export type {
	IntegrationDescriptor,
	DescriptorOperation,
	IntegrationCatalogFile
} from './domain/integration-descriptor';
// `integrationManifests` never lists a test-only provider. A page that must show them in the E2E run
// (`APP_ENV=test`) reads `integrationManifestsFor(setting)` with the app's settings instead.
export { integrationManifests, integrationManifestsFor } from './adapters/integration-catalog';
export type { Effort, ListedModel } from './domain/ai-generate';

export { default as IntegrationCatalog } from './ui/integration-catalog.svelte';
export { default as OperationRunner } from './ui/operation-runner.svelte';
