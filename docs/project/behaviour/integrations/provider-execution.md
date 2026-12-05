---
fact: integrations/provider-execution
owner: integrations
---

# Provider execution

## Fact

A product capability executes against a tenant's connection through a versioned provider contract;
product code supplies a connection id and never receives credentials or a vendor client.

## Examples

- Given a provider advertises an operation, it passes the shared provider contract before it can be
  registered.
- Given a connection and supported operation, execution resolves credentials inside the integrations
  boundary and returns a vendor-neutral result.
- Given an unsupported operation, execution fails before calling a provider implementation.
- Given a new provider, generated registries expose it without adding a vendor switch to product
  code.

## Contract anchors

- Manifest vocabulary: `src/lib/modules/integrations/domain/integration-manifest.ts`
- Provider port: `src/lib/modules/integrations/ports/integration-provider.ts`
- Execution behaviour: `src/lib/modules/integrations/application/execute-operation.ts`
- Proof: `src/lib/modules/integrations/application/provider-contract.test.ts` and
  `execute-operation.test.ts`
