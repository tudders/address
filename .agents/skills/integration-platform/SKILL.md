---
name: integration-platform
description: Design, implement, or consume user-configurable third-party integrations in this repository. Use for provider plug-ins, tenant connections, OAuth or API-key credential lifecycles, operation schemas, capability contracts, integration execution, webhooks, polling, queues, sync workflows, MCP or AI tool exposure, and product features that read from or write to systems such as Xero, Shopify, Google Photos, GitHub, Jira, or OpenRouter.
---

# Integration Platform

Treat integrations as a reusable product capability with two deliberately separate developer
journeys: adding a provider and using a configured connection. Read `tech.md`,
`docs/architecture/README.md`, and `docs/architecture/integrations-at-scale.md` before changing the
integration architecture. `docs/architecture/using-a-connection.md` is the consumer-side walkthrough;
the `openrouter` provider is the reference plug-in. Follow `docs/architecture/adding-a-feature.md` for
the vertical-slice shape.

## Model the seam

Keep these concepts distinct:

- **Provider:** code for one external system. One plug-in exists per vendor.
- **Connection:** tenant-owned data for one configured provider account. Many connections may use
  one provider.
- **Capability:** vendor-neutral behavior such as `photos.read`, `finance.read`, `issues.read`,
  `ai.generate`, `data.read`, or `data.write`. Every capability describes acting on a tenant's data in
  an account the tenant owns.
- **Operation:** one typed action advertised by a provider and invoked through a connection.
- **Execution:** one authorized, traceable attempt to run an operation.

Providers are code; connections are data. Product code supplies a `connectionId`, never credentials
or a vendor client.

## Decide what belongs here

Ask one question: **whose account is the credential for?**

- **The operator's account** — the one account the app itself runs on, provisioned once by whoever
  operates this app, living in a Worker secret. This is infrastructure. It belongs in `adapters/` of
  the module that owns the capability, behind that module's port.
- **A tenant's account** — one account per customer, connected by that customer at runtime, living
  encrypted in the credential vault, revocable by them. This is tenant data with a lifecycle. It
  belongs in `integrations` as a provider plug-in.

Do not decide by vendor. The same vendor is routinely both, and the two are unrelated code:

|               | Operator-owned (runs the app)                                                                | Tenant-owned (serves the user)                                                                               |
| ------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Stripe        | the app charges its customers — `billing/adapters/stripe/`, reached through `BillingGateway` | the app reads a customer's revenue for analytics — `integrations/adapters/providers/stripe/`, `finance.read` |
| OpenRouter    | the app's own key powers a built-in feature — an adapter of an AI capability                 | the tenant brings their own key and pays for their own usage — a provider plug-in, `ai.generate`             |
| Count         | exactly one, at deploy time                                                                  | zero to many per tenant, at runtime                                                                          |
| Failure means | the app is broken; page the operator                                                         | one tenant's connection needs reconnecting; tell that tenant                                                 |

When both roles exist for one vendor, they stay two separate implementations with two clients and two
sets of DTOs. That duplication is deliberate: the accounts differ, the lifecycles differ, and the
blast radius of a mistake differs. Do not hoist a shared vendor client into `shared/`, `platform/`,
`components/`, a route, a module's `ui/`, or a module's `client.ts`/`server.ts` to remove it — for
this reason `bun run architecture:check` rejects vendor SDKs everywhere except `adapters/`. Construct
a vendor in an adapter and re-export the result through `server.ts`.

Do not create vendor-named modules in either direction: Stripe is an adapter of `billing` on one side
and a provider plug-in on the other, never `src/lib/modules/stripe/`.

Keep product-specific orchestration outside the integration kernel. Privacy filtering, revenue
aggregation, photo analysis, and ticket workflows belong to their owning product modules. The
integration kernel supplies connections, schemas, execution, and delivery primitives.

## Add a provider

Run `bun run integration:new <provider-id>`. Never hand-roll the provider folder or edit generated
registries.

Complete the generated package with this shape:

```text
adapters/providers/<provider-id>/
  manifest.ts        metadata, auth modes, capabilities, operations
  auth.ts            credential mapping, OAuth exchange and refresh behavior
  client.ts          Workers-safe HTTP transport and vendor DTOs
  operations.ts      typed input/output descriptors and JSON Schemas
  mapper.ts          vendor DTOs to integration or capability values
  provider.ts        stable provider contract implementation
  webhook.ts         verification and parsing when declared
  provider.contract.test.ts   shared contract compliance
  README.md           provider-specific setup and operational notes
```

Keep SDKs, endpoints, vendor DTOs, and vendor error types inside the provider package. Prefer a small
Fetch-based client when a vendor SDK is not Workers-safe. Map failures to the shared integration error
shape and classify authentication, rate limits, invalid input, transient unavailability, and permanent
provider failures.

Declare only implemented capabilities. Require every operation to have stable input and output
schemas; action ids with `unknown` payloads are not a sufficient public contract. Regenerate the
registry and run the shared contract suite after changing a manifest.

## Implement the connection lifecycle once

Own connection behavior in the `integrations` bounded context, not in provider-specific routes or
tables. A connection record should cover at least:

```text
id, tenant_id, provider_id, external_account_id, display_name,
auth_mode, credential_ref, granted_scopes, status,
expires_at, refresh_after, created_by, created_at, updated_at
```

Expose generic connect, callback, test, reconnect, and revoke use cases through
`src/lib/modules/integrations/server.ts`. Routes import that entry point only. Bind OAuth state to the
tenant, user, provider, intended connection, redirect target, and a short expiry. Prevent replay and
verify tenant ownership on every read or mutation.

Use Worker secrets for application-level provider client secrets and the credential-encryption key.
Store tenant access tokens, refresh tokens, API keys, and webhook secrets as encrypted connection
credentials behind a credential-vault port. Store ciphertext, nonce, algorithm/key version, and
rotation metadata; never plaintext. Support key rotation without rewriting provider code.

Never put credentials in URLs, browser data, logs, traces, queue messages, workflow parameters, or
provider-neutral domain objects. Resolve and decrypt credentials inside the executor by connection id,
keep them in memory only for the call, and discard them afterward. Serialize refreshes per connection
when concurrent refresh could invalidate tokens.

## Expose two consumption modes

Use **typed capability mode** for normal product modules. Define ports in product language, such as
`PhotoLibrary`, `FinanceSource`, `IssueSource`, or `LanguageModel`, and bind them to integration
connections in composition. A product use case must not import a provider or vendor DTO.

Use **dynamic operation mode** for workflow builders, MCP servers, and AI analysis tools. Allow callers
to enumerate authorized operations and their JSON Schemas, then execute one by `connectionId` and
`operationId`. Back both modes with the same provider operation definitions and execution runtime.

A server-side execution request should resemble:

```ts
await integrations.execute({
	tenantId,
	connectionId,
	operationId,
	input,
	idempotencyKey,
	traceId
});
```

The runtime must authorize the tenant, load the connection, resolve credentials, refresh when needed,
validate input, load the generated provider implementation, execute, validate/map output, normalize
errors, and record execution metadata. Export this API from `server.ts`; export only browser-safe
catalog metadata, schemas, and UI from `client.ts`.

Normalize every failure into the result type, including the ones a dependency raises: an unresolvable
credential ref, an unregistered provider id, a repository outage, and a provider handler that throws
instead of returning. A caller must never need both a result check and a try/catch. Keep execution
records metadata-only — tenant, connection, provider, operation, idempotency and trace ids, outcome,
failure code, duration — so recording never becomes payload retention by the back door.

## Move data safely

Choose synchronous execution for short calls that need no durable retry. Use a Queue for burst
absorption, rate-limit backoff, and retryable work. Use a Workflow for durable multi-step syncs or work
that waits for external events. Use a per-connection Durable Object only when ordering, token refresh,
or another invariant needs serialization.

Queue jobs carry tenant, connection, provider, operation, idempotency, and trace ids. They do not carry
credentials. Prefer references over large or sensitive payloads. Put retained payloads behind a
module-owned port with an R2 adapter; keep relational execution metadata in D1 and ephemeral caches in
KV.

Treat payload retention as product policy. Metadata-only should be possible. Persisting raw input,
filtered output, or both must be explicit, tenant-authorized, encrypted when sensitive, bounded by
retention, and deletable. A no-persistence transfer cannot offer durable retry unless the executor can
refetch the source data.

Verify webhooks before parsing, acknowledge after durable enqueue, and deduplicate by the provider's
delivery id. Keep provider-specific signature logic inside its provider package.

## Preserve product boundaries

Let provider schemas expose stable field paths and optional classifications so product modules can
build mapping, disclosure, or filtering behavior. Keep those policies out of provider code. Default
privacy-sensitive allowlists to dropping unknown fields so vendor schema expansion does not disclose
new data silently.

Do not create provider-specific routes, connection tables, credential flows, retry loops, or error
shapes. Do not add switch statements for provider resolution. Do not let routes or product modules
reach into `adapters/providers`.

## Work test-first

Deliver the smallest complete vertical slice:

1. Add or extend the domain value and failing test.
2. Define the required port or operation descriptor.
3. Implement the application use case.
4. Implement the connection, credential, provider, and platform adapters involved.
5. Expose the smallest public surface through `client.ts` or `server.ts`.
6. Add a thin, schema-validating route or background entry point.
7. Exercise one real provider journey end to end.

Test domain and application behavior with in-memory ports, provider packages with the shared contract
suite, credentials and bindings with Miniflare, and user-visible connection flows with Playwright.
Finish by running the relevant tests plus `bun run architecture:check`, `bun run check`, and
`bun run lint`.
