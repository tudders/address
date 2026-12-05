# Integrations at 100-provider scale

`integrations` is one bounded context. Jira, Slack, GitHub, and Salesforce are provider plug-ins, not
separate interpretations of connection management. Create one with:

```sh
bun run integration:new jira
```

The generator creates the same manifest, authentication mapping, vendor client, domain mapper,
provider implementation, documentation, and contract test for every provider. The architecture check
rejects incomplete providers and requires a webhook adapter whenever a manifest enables webhooks.

## Stable provider contract

Every provider has a versioned declarative manifest and implements the same capability-based contract.
Manifests declare authentication, actions, webhooks, and polling. A provider may implement only what
its manifest advertises. Shared contract tests reject drift.

Provider DTOs never leave their package. `client.ts` owns HTTP transport; `mapper.ts` translates vendor
DTOs into integration-domain values; `provider.ts` implements the stable port. Application code loads
providers through the generated registry and never imports Jira or another vendor directly.

## Control plane and execution plane

The web/control plane owns the catalog, connection records, OAuth callbacks, user configuration, and
job submission. It imports the small manifest registry, not provider implementations or vendor SDKs.

The execution plane owns provider API calls, webhook processing, retries, polling, and synchronization.
It imports the executable provider registry. As volume grows, deploy it independently:

```text
Static assets / web Worker
          |
          v
Integration control plane -> Queue -> executor shard(s) -> provider APIs
                                    -> Workflow for long-running sync
Webhook ingress Worker ----> Queue
Per-connection Durable Object serializes operations only where ordering is required
```

Executors can be sharded by bundle size, traffic, reliability boundary, or data residency without
changing provider contracts. A high-risk or unusually large provider can move to a dedicated Worker;
the control plane still addresses it by provider id. Queues absorb bursts and provide retry/backpressure;
Workflows are reserved for durable multi-step jobs; Durable Objects are reserved for coordination.

## Non-negotiable rules

- No provider-specific route, database, credential lifecycle, retry loop, or error shape.
- No vendor SDK in the web/client graph.
- No manually maintained provider switch statement.
- No credentials in queue messages; executors resolve encrypted credentials by connection id.
- Webhook ingress acknowledges quickly after verification and durable enqueue.
- Every outbound operation carries tenant, connection, provider, operation, idempotency, and trace ids.
- Every provider passes the same contract suite before registry generation succeeds.
