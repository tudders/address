# Integrations — handover

Session of 2026-08-04. All work is **uncommitted** on `main`. Nothing has been pushed.

## Verified end to end in the browser (2026-08-04, second session)

The full click-through has now been run against the user's live mock fleet. Every step below was
observed in the browser or in local D1, not inferred:

| Step                                                     | Result                                                                                                                       |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Connect → authorize redirect                             | Builds `client_id`, `state`, `code_challenge` (S256), lands on the vendor consent screen                                     |
| Approve → callback                                       | `Connected Mock SaaS 01.`, connection row `active`                                                                           |
| Credentials at rest                                      | `AES-GCM`, per-record nonce, opaque ciphertext in `integration_credential`                                                   |
| Test                                                     | `Mock SaaS 01 is working.`                                                                                                   |
| Execute (`products.list`, `orders.list`, `profile.read`) | `ok: true`, output validated, all three recorded `success` in `integration_execution`                                        |
| Refresh                                                  | Backdating `refresh_after` rotated `credential_ref`, deleted the old row, moved expiry forward, and the call still succeeded |
| Deny                                                     | `Authorization was cancelled, so nothing was connected.`                                                                     |
| Replayed callback                                        | `This authorization link has expired or was already used.`                                                                   |
| Revoke                                                   | `Revoked Mock SaaS 01.`, status `revoked`, credential row destroyed (0 rows)                                                 |
| Execute after revoke                                     | `authentication` / `Connection has been revoked.`                                                                            |
| Reconnect                                                | Re-runs authorize and reactivates **the same** connection row (count stays 1) with a fresh credential ref                    |

Three real defects were found and fixed doing this — see "Fixed this session".

## Fixed this session

1. **The callback returned 500 on every authorization.** `+server.ts` exported `callbackUrl`, and
   SvelteKit permits only its known handler exports there. `+page.server.ts` also imported it _from
   that route_, which the architecture rules forbid. `callbackUrl` now lives at
   `domain/callback-url.ts` and is re-exported from `server.ts`; both routes import it from there.
2. **Every operation would have failed output validation.** The catalog declared
   `{products,total}` / `{orders,total}` / `{id,name,organization}`, but the fleet returns
   `{instance,data}`. `executeOperation` validates output (`execute-operation.ts:137`), so all 36
   declared operations were unrunnable. Schemas in `src/lib/config/integrations.json` now match the
   live payloads.
3. **`architecture:check` could not see defect 1.** Its route rule only fired on imports resolving
   into `src/lib/modules/`, so a route importing another route passed. There is now an explicit
   route-imports-route rule, confirmed against a negative control.

## Environment

`.dev.vars` now carries the 25 `INTEGRATION_` keys (encryption key + 12 mock client id/secret
pairs), appended once with the user's explicit approval. Values come from
`docs/test/oauth-connections.json`.

## What was asked for, and what exists now

An integrations section in the app shell that any product built on this template inherits, where
integrations are **declared as data** (one app ships 3, another 27) rather than hand-coded per
vendor, and where a user connects a third-party account through a real OAuth redirect and the
resulting credentials are stored encrypted.

That is built. Two connection styles work end to end in code and unit tests:

- **Authorization-code OAuth** (HubSpot/Xero shape): authorize redirect → consent → callback with
  `code` → token exchange → access + refresh tokens stored encrypted → automatic refresh before
  expiry.
- **Direct credentials**: API key, and OAuth client-credentials, both connected from a form.

## Current state of the gate

```
bun run test:unit        130 passed (19 files)
bun run check            0 errors
bun run lint             clean
bun run architecture:check   passed
```

Local D1 migrations `0005_smooth_nocturne` (connections, credentials, executions) and
`0006_parched_redwing` (OAuth state) are generated and applied.

## Still unverified

- **API-key providers** (`openrouter`): `connect` / `test` / `revoke` from the form have not been
  clicked through, because that needs a real OpenRouter key. The declarative API-key path is
  exercised only by unit tests.
- **`oauth2-client-credentials`**: no integration in the catalog uses it, so the per-call token
  exchange in `http-provider.ts` is unit-tested only. The fixture's mocks do accept the grant
  (verified by hand with curl), so a descriptor could be added to cover it.

## How the mock fleet actually works

The user runs it; it is **not** in this repo. `127.0.0.1:4200/authorize/{1..12}` is only the consent
screen — approving redirects to the issuer at `localhost:410{0..11}/authorize`, which mints the code
and redirects to our callback. Token, refresh, and the sample APIs live on the issuer ports. The
token response carries `access_token`, `refresh_token`, `id_token`, `expires_in: 3600`,
`scope: "dummy"` — and **no** `account_id`, so `external_account_id` stays null (harmless; the
descriptor's `accountIdPath` yields null rather than failing). API payloads are `{instance, data}`.

## Where things live

```
src/lib/config/integrations.json         the app's declared integrations (12 mock entries)
src/lib/modules/integrations/
  domain/integration-descriptor.ts       JSON descriptor -> IntegrationManifest, with validation
  domain/connection.ts                   connection entity, statuses, browser-safe summary
  domain/credential-fields.ts            which auth styles connect from a form
  domain/callback-url.ts                 the single redirect URI, built in one place
  ports/oauth-client.ts                  authorize URL / exchange / refresh
  ports/oauth-state-store.ts             single-use state binding a callback to a tenant
  ports/connection-repository.ts         read + write, every method tenant-scoped
  ports/credential-vault.ts              store / resolve / delete
  application/start-authorization.ts     step one: state + PKCE, returns vendor URL
  application/complete-authorization.ts  step two: consume state, exchange code, store connection
  application/refresh-credentials.ts     refresh token exchange, called by the executor
  application/execute-operation.ts       one path from connectionId to a provider call
  application/connect|reconnect|revoke|test-connection|list-connections.ts
  adapters/declarative/catalog.ts        loads + validates the JSON catalog at module load
  adapters/declarative/http-provider.ts  turns any descriptor into a provider
  adapters/declarative/oauth-client.ts   authorization-code client (PKCE S256)
  adapters/d1/*.ts                       connections, credentials (AES-256-GCM), executions, state
  adapters/provider-loader.ts            code plug-ins first, then declarative; supplies app secrets
  ui/                                    integration-catalog, provider-card, connection-card
src/routes/app/integrations/             page + actions (authorize, connect, reconnect, test, revoke)
src/routes/api/integrations/callback/    one callback URI for every vendor
scripts/generate-credential-key.ts       bun run integration:key
docs/test/oauth-connections.json         user-provided fixture; source of truth for the mock fleet
```

## Commands

```
bun run integration:key      generate an INTEGRATION_CREDENTIAL_KEY
bun run integration:new      scaffold a code plug-in (unchanged)
bun run db:migrate:local     apply migrations
```

`package.json` still declares `integration:mock -> scripts/mock-integrations.ts`, **and that file
does not exist** — the script can only error. The user's own fleet does this job, so the entry is
dead. Delete it or write the script; do not trust the earlier claim that it works.

## Decisions worth not re-litigating

- **Two sources, one surface.** Code plug-ins (`adapters/providers/`) and JSON descriptors produce
  the same `IntegrationManifest`; the executor, UI, and vault cannot tell them apart. A code plug-in
  wins an id clash. The descriptor format deliberately covers only "HTTP request to a fixed
  endpoint" — anything needing behaviour is a plug-in.
- **App secrets vs tenant secrets.** A vendor OAuth registration (`clientIdEnv`/`clientSecretEnv`)
  is the _operator's_, shared by all tenants, read from Worker secrets in the adapter. Only the
  resulting tokens are tenant data, encrypted in the vault. Missing app secrets must not break the
  catalog — they degrade to "not configured" on that one integration.
- **One callback URI** (`/api/integrations/callback`) for every vendor; the provider comes from the
  stored state, so a code from one vendor cannot be presented as another's.
- **State is consumed with `DELETE … RETURNING`** — the delete _is_ the single-use lock. Tenant and
  user on a new connection come from that row, never from the request.
- **Refresh lives in the executor**, before the call, once `refreshAfter` passes. A rejected refresh
  token marks the connection `error`; a vendor _outage_ does not.
- **Catalog validation is hand-written**, not Cabidela: Cabidela applies a nested object's `required`
  even when the property is absent, and descriptors _contain_ JSON Schemas. Cabidela still guards
  everything arriving from users, including the callback query.
- **A tenant is one user today** (`tenantOf()` in the page server). Every use case already takes
  `tenantId`; that function is the only line to change when workspaces gain membership.

## Open items

- See `docs/project/behaviour/integrations/webhooks-and-return-urls.md` for the 2026-08-04 review
  follow-ups: generic provider webhook ingress and durable handoff, safe canonical return URLs,
  callback-user binding, denial-state consumption, and Stripe delayed-payment confirmation.
- **Nothing runs an operation from the UI.** The connection card offers Test / Revoke / Reconnect
  only, and no route executes one, so the whole point of the platform is invisible in the app. The
  execution checks above were done through a throwaway route that has been deleted. A "run this
  operation" affordance is the obvious next slice — it is a product decision, not a gap in the
  kernel.
- **Expired `integration_oauth_state` rows are never swept.** An abandoned or denied authorization
  leaves its row until `expires_at` passes, and nothing deletes it after that. Two such rows are in
  local D1 now. Harmless (single-use and time-bounded), but it wants an alarm or cron.
- `docs/architecture/using-a-connection.md` predates all of this and is stale.
- A stranded `workerd.exe` from an earlier session held port 8791 and could not be killed (access
  denied, even with `taskkill /F`), which makes `bun run dev` fail with "Timed out waiting for auth
  rate-limit runtime". Workaround used: run the runtime on another port
  (`wrangler dev --config workers/auth-rate-limiter/wrangler.jsonc --port 8792 --local`) and
  `vite dev` separately. A reboot clears it. Note vite binds `[::1]` only — `127.0.0.1:5173`
  refuses, `localhost:5173` works.
- Five screenshots (`integrations.png`, `catalog.png`, `search.png`, `oauth-cards.png`,
  `not-configured.png`) were left in the repo root by browser verification. The user was asked twice
  about deleting them and has not answered — do not delete without asking. Playwright also writes
  `.playwright-mcp/`; check it is gitignored before committing.
- Refresh is not serialized per connection. Two concurrent refreshes both succeed; with a vendor that
  rotates refresh tokens the loser's is already invalid and its next call refreshes again. Proper
  serialization needs a per-connection Durable Object.
- Declarative integrations do not support webhooks or polling (`webhooks: false, polling: false` in
  every generated manifest). Webhook-capable vendors need a code plug-in.
- `authorization-code` connections have no `externalAccountId` unless the token response carries one
  (`accountIdPath`, e.g. HubSpot's `hub_id`). The fleet does **not** return one despite the
  descriptor asking for `account_id`, so every connected mock has `external_account_id = null`.

## Working style notes for this user

- Action over asking; don't stop to ask what can be derived from files, tests, or logs.
- Never claim done without running it in the browser.
- Never modify `.env` / `.dev.vars` / credentials files. Confirm before deleting files or any git
  operation. Never push to `main`.
- Lead with what changed or what was found, not with what is about to be done. No emoji.
