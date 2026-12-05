# Using a connection from a product module

This is the second integration journey. The first, "add a provider," lives in
`integrations-at-scale.md`. This one is the consumer side: how product code runs an operation through
a tenant's connection **without importing a provider, a vendor SDK, or credentials**.

The rule that makes it boring: _providers are code; connections are data._ A product supplies a
`connectionId`; the runtime does the rest.

## What the runtime does for you

`executeOperation` (exported from `integrations/server.ts`) is the single path from a connection id to
a provider call:

```
authorize tenant  ->  load connection  ->  validate input schema  ->  resolve + decrypt credentials
   ->  load provider  ->  execute  ->  validate output schema  ->  record metadata
   ->  normalized IntegrationResult
```

Every read is tenant-scoped, credentials are resolved just-in-time inside the executor and never
returned to the caller, and both input and output are checked against the operation's JSON Schema.

`executeOperation` never throws. A vault that cannot resolve a credential ref, a connection pointing
at an unregistered provider, a repository outage, and a provider handler that throws instead of
returning all come back as an `IntegrationResult` failure, so callers check `result.ok` and never
also need a try/catch.

## Compose the dependencies once

The executor depends on ports, so wire the adapters in composition. Locally or in tests, the in-memory
adapters are enough; in production, swap them for the D1 connection repository and the encrypted
credential vault without touching product code.

```ts
import {
	createInMemoryConnectionRepository,
	createInMemoryCredentialVault,
	createInMemoryExecutionRecorder,
	loadIntegrationProvider,
	type IntegrationDependencies
} from '$lib/modules/integrations/server';

const deps: IntegrationDependencies = {
	connections: createInMemoryConnectionRepository(seededConnections),
	credentials: createInMemoryCredentialVault(seededSecrets),
	loadProvider: loadIntegrationProvider,
	// Optional. Supplied, every attempt is recorded; omitted, the executor runs without metadata.
	executions: createInMemoryExecutionRecorder()
};
```

## Mode 1 — typed capability

Ordinary product code depends on a capability port, never a provider. Bind a connection to the port in
composition and hand the port to the use case:

```ts
import { createLanguageModel } from '$lib/modules/integrations/server';
import type { LanguageModel } from '$lib/modules/integrations/server';

const model: LanguageModel = createLanguageModel(deps, { tenantId, connectionId });

// The product only knows LanguageModel. Whether the connection is OpenRouter or another host is
// invisible here.
const { text } = await model.generate({
	model: 'openai/gpt-4o-mini',
	prompt: 'Summarise this ticket.'
});
```

A product declares its own capability ports in product language — `PhotoLibrary`, `FinanceSource`,
`IssueSource` — and provides a `create*` binding beside each, exactly as `createLanguageModel` does.
Several providers can back one capability, so a revenue-analytics feature can hold many
`FinanceSource` bindings — one per customer's Stripe or Xero connection — and never branch on the
vendor. Note the direction: `FinanceSource` reads a _tenant's_ account. The app's own Stripe account
is `billing`'s payment processor and is reached through `BillingGateway`, not through a connection.

## Mode 2 — dynamic operation

Workflow builders, MCP servers, and AI analysis tools don't know their operations at build time. They
enumerate what a tenant can do, expose the JSON Schemas as tools, then execute the chosen one by id:

```ts
import { executeOperation, listAvailableOperations } from '$lib/modules/integrations/server';

// Discover: one entry per operation across the tenant's connections, each with input/output schemas.
const tools = await listAvailableOperations(deps, { tenantId, connectionIds });

// Execute the tool the model picked.
const result = await executeOperation(deps, {
	tenantId,
	connectionId: tools[0].connectionId,
	operationId: tools[0].operationId,
	input
});
if (!result.ok) {
	// Normalized failure: result.error.code is one of authentication | rate-limited | invalid-request
	// | provider-error | unavailable, with retryable and optional retryAfterSeconds.
}
```

Both modes run on the same operation definitions and the same executor. Typed mode is dynamic mode
with the operation id pinned and the result unwrapped into a thrown error.

## Where product concerns live

The runtime returns canonical payloads and schemas; it does not filter, aggregate, or retain them.
Those are product policy:

- **Privacy / disclosure:** filter `result.value` in a product-owned exchanges module after execution.
- **Execution records:** the recorder stores metadata only — tenant, connection, provider, operation,
  `idempotencyKey`, `traceId`, outcome, failure code, duration. Never a payload. `idempotencyKey` is a
  correlation id carried into the record and onto queue jobs; the synchronous executor does not replay
  a prior result, because replay means retaining payloads.
- **Cross-connection workflows:** a revenue aggregator loops its `FinanceSource` bindings; a photo/AI
  product orchestrates `PhotoLibrary` + `LanguageModel`.
- **Payload retention:** metadata-only by default; persisting raw input or output is an explicit,
  tenant-authorized, product decision behind an R2-backed port.

Keep these out of the integration kernel and out of provider packages. See
`integrations-at-scale.md` for the provider-authoring side and the control-plane/execution-plane split.
