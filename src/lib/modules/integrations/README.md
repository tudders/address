# Integrations module

This bounded context owns connection lifecycles and provider execution contracts. Vendors are
adapter plug-ins under `adapters/providers/<provider-id>`; application and route code must never import a provider
directly. Use `bun run integration:new <provider-id>` and commit the regenerated registry.

Every provider declares a versioned manifest, implements only the capabilities it advertises, and
passes the shared contract suite. The control plane loads provider metadata; execution runtimes load
provider implementations through the generated registry.

## Capability contracts: `ai.generate`

Some capabilities own their operations, so a product can run them on any provider's connection
without knowing which provider it is (models stage 1). `domain/ai-generate.ts` defines the
`ai.generate` contract:

- `chat.converse`: a conversation turn (messages, `maxTokens`, `reasoning` `none` … `max`, `tools`,
  `toolChoice`, `webSearch`) answered with text, `toolCalls`, `citations`, and usage (tokens, cost,
  searches). It streams `text`. Messages are `system`, `user`, `assistant` (with the `toolCalls` it
  made, recall R2), and `tool` (`toolCallId`, the answer to one call). `checkConversation` holds the
  roles to their fields and every call to one answer before anything else; a provider runs it first
  and answers `invalid-request` without a network call, since the schema cannot say it.
- `models.list`: every model the account can converse with, as `ListedModel` (identity, limits,
  modalities, tools, search, reasoning, structure, sampling, prices per million tokens, moderation,
  the provider's benchmarks as `evidence`, and the provider's own entry as `source`).

A provider declaring `ai.generate` declares both, with exactly these definitions;
`validateProviderContract` fails it otherwise. It may add operations of its own. `server.ts` exports
the TypeScript shapes (`ConverseInput`, `ConverseOutput`, `ListedModel`, `ModelsListOutput`,
`Effort`), `providersWith(capability, settings?)` (the provider ids declaring a capability), and
`providerOfSealed(sealed)` (the provider inside a sealed connection, read without opening it).

## Test-only providers

A manifest may say `testOnly: true`. Such a provider exists only in the E2E run, when the app's
`APP_ENV` is `test`: `integrationManifestsFor(settings)` lists it, `providersWith` names it, and the
provider loader loads it, so it can be connected and run. Everywhere else the loader refuses it
before importing its code and the catalogue (`integrationManifests`, `integrationManifestsFor`
without that setting) does not list it, so a stored connection or a forged form naming it fails as an
unknown provider. `test-models-a` and `test-models-b` are the two today: `ai.generate` over fixed,
real-shaped lists (`adapters/providers/_test-models/`), steered by the API key (`drop:<model-id>`,
`fail-list`). They are made with `bun run integration:new` like any provider; their shared code sits
in an `_`-prefixed folder, which the registry generator and the layout check pass over.

## Two ways to add an integration

Most integrations are an HTTP API behind an API key or an OAuth client-credentials exchange, and
writing a TypeScript plug-in for each one does not scale to an app with twenty-seven of them. So
there are two sources, and everything downstream treats them identically — same manifest, same
executor, same UI, same vault:

| Source           | Where                               | Use when                                                                        |
| ---------------- | ----------------------------------- | ------------------------------------------------------------------------------- |
| **Declarative**  | `src/lib/config/integrations.json`  | The integration is HTTP requests to fixed endpoints with a standard credential  |
| **Code plug-in** | `adapters/providers/<provider-id>/` | It needs pagination cursors, request signing, a non-HTTP transport, or webhooks |

A declarative entry names its `baseUrl`, its `auth`, and its operations as `{ method, path }` plus
input/output JSON Schemas. `adapters/declarative/http-provider.ts` turns any of them into a provider;
`adapters/declarative/catalog.ts` validates the file at load, so a malformed entry fails the first
request with the integration named rather than one tenant's execution. A code plug-in of the same id
wins, because a hand-written provider exists precisely when the declarative format was not enough.

Do not grow the descriptor format into a programming language. When an integration needs behaviour,
it needs a plug-in — that seam already exists.

To exercise the whole path without a vendor account: `bun run integration:mock` starts one mock
OAuth + API server per entry in `docs/test/oauth-connections.json`, on the ports the demo catalog
points at. Their client ids and secrets are in that fixture.

## Connection lifecycle

Providers are code; connections are data. `createIntegrations(env)` in `server.ts` is the composition
root — routes name a use case and never construct an adapter:

| Use case                  | What it does                                                            |
| ------------------------- | ----------------------------------------------------------------------- |
| `connect`                 | Verifies credentials with the provider, then stores connection + secret |
| `reconnect`               | Writes new credentials under a fresh ref and reactivates the connection |
| `test`                    | Asks the provider if it still works, writes the answer to `status`      |
| `revoke`                  | Destroys the credentials, keeps the row as `revoked`                    |
| `listConnections`         | Tenant's connections, without credential refs or tenant ids             |
| `listAvailableOperations` | Operations the tenant's **active** connections can run, with schemas    |
| `execute`                 | One authorized operation call by `connectionId` and `operationId`       |

**Streaming operations.** An operation may declare `streams`, the one string field of its output it
can deliver in pieces. A caller that passes `onPartial` to the executor then hears that field as it
arrives; an operation that declares none never gets a listener, whoever asks. Streamed text is
provisional: the handler still returns the whole output, the executor validates it against the
schema as always, and a whole that differs from what was streamed fails as `provider-error` ("The
stream did not match the result."). On any failure the caller discards what it heard.

## OAuth authorization-code (HubSpot, Xero, Google)

The redirect flow, end to end:

```
Connect button (POST ?/authorize)
  -> startAuthorization: mint single-use state + PKCE verifier, store server-side
  -> redirect to the vendor's authorize URL (challenge travels, verifier does not)
  -> tenant consents (or denies -> ?error=access_denied, reported as a cancellation)
  -> GET /api/integrations/callback?code=&state=
  -> completeAuthorization: consume state, exchange code, store tokens, create connection
  -> executor refreshes the access token before it lapses, forever
```

One registered redirect URI serves every vendor (`/api/integrations/callback`); which provider a
callback belongs to comes from the stored state, so a code issued by one vendor cannot be presented
as another's, and adding an integration adds no route.

The `state` row carries the tenant, user, provider, PKCE verifier, and return path, expires in ten
minutes, and is consumed with `DELETE ... RETURNING` — the delete _is_ the single-use lock, so a
replayed callback finds nothing. The tenant on the new connection comes from that row, never from
the request.

The app's client id and secret per vendor are Worker secrets named by the catalog entry
(`clientIdEnv` / `clientSecretEnv`) — the operator's one registration with the vendor, shared by
every tenant. Only the resulting tokens are tenant data. Missing secrets do not break the catalog:
the integration renders and says which secrets to set.

Token refresh happens in `executeOperation`, before the call, once `refreshAfter` passes. A rejected
refresh token marks the connection `error` (reconnect needed); a vendor outage does not, because a
valid connection must not be demoted by someone else's downtime.

`markRefreshDue` brings that schedule forward to now so the next execution has to renew, which is
what makes the refresh path observable without waiting out a vendor's hour-long expiry. It rewrites
a timestamp and never touches credentials. The operation runner (`ui/operation-runner.svelte`, on
the diagnostics page) pairs it with a run: pick a connection and an operation, submit input JSON,
and the result shows the response, the connection's token schedule either side of the call, and
whether the token was renewed.

API keys and the OAuth **client-credentials** flow are connected from a form instead: both are
credentials the tenant already holds, with no redirect involved.

## Credentials at rest

`INTEGRATION_CREDENTIAL_KEY` (base64, 32 bytes, `bun run integration:key`) encrypts tenant
credentials with AES-256-GCM in `adapters/d1/credential-vault.ts`. Ciphertext, nonce, algorithm, and
key version are stored per row so a key can be rotated without rewriting provider code. Nothing else
in the app can read that table into plaintext: the executor resolves a credential by ref, holds it
for one call, and discards it.

Listing connections and browsing the catalog work without the key — only connect, reconnect, test,
and execute need it.
