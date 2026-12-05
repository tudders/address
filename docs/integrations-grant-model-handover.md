# Integrations — grant model and descriptor contract (handover)

Written 2026-08-07 for the next session. **Nothing in this document is implemented yet.** It is the
design agreed with the user in conversation, recorded so it can be built without re-deriving it.

Read `docs/integrations-handover.md` first for what already exists and works. This document only
covers what changes and why.

## The goal this serves

The template must be **integration ready on clone**. The user's stated expectation, verbatim: "I
clone and config and off we go." Integration definitions are expected to come from a library
authored _outside_ this template — a set of descriptors you drop in to get tiles for Xero, Shopify,
and so on. Nobody should refactor the kernel per project.

That makes the descriptor format a **published contract**, and it is the one part that cannot be
fixed later without breaking every consumer. Hence the ordering below: format first.

## Why the current model cannot express Xero or Shopify

Verified against the code, not inferred.

| Vendor      | What it needs                                                         | Why it fails today                                                                                     |
| ----------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| **Shopify** | Host is per-shop: `{shop}.myshopify.com`, known _before_ the redirect | `baseUrl` and `authorizationUrl` are fixed strings; `http-provider.ts:249` joins with no interpolation |
| **Xero**    | `Xero-Tenant-Id` header on every call, _alongside_ `Authorization`    | `applyCredential` (`http-provider.ts:258-265`) supports exactly one placement, one value, one slot     |
| **Xero**    | One consent yields N organisations, discovered via `GET /connections` | `accountIdPath` reads only the token response; there is no post-exchange discovery step                |

Two distinct mechanisms fall out of that, and they must not be collapsed into one:

- **Pre-auth collection** — a value the tenant supplies _before_ the redirect, because the authorize
  URL itself contains it (Shopify `shop`, Zendesk `subdomain`, Jira `site`, NetSuite account id).
- **Post-auth discovery** — values fetched _after_ token exchange, unbounded in count (Xero orgs).

## Why a second table is required, not merely tidier

One Xero authorization yields one access/refresh token pair addressing N organisations. The token is
shared; the target is not. Putting N connection rows against one `credential_ref` is broken on two
paths today:

- `revoke-connection.ts:51` — `credentials.delete(connection.credentialRef)`, unconditional. Revoking
  one org destroys the credential the other orgs still use. They fail silently, and revoke is
  idempotent so nothing errors.
- `refresh-credentials.ts:74-93` — mints a new ref, updates **one** connection row, deletes the old
  ref. The other N-1 rows now point at a deleted ref and fail authentication on their next call.

So the authorization and the addressable target are separate entities. Split them.

## Target schema

Both tables in `adapters/d1/schema.ts`. A foreign key from connection to grant is fine — the existing
"no foreign key" comment in that file is about **cross-module** coupling to auth's `user` table, not
about relationships inside this module's own schema. Do not over-apply it.

```ts
export const integrationGrant = sqliteTable(
	'integration_grant',
	{
		id: text('id').primaryKey(),
		tenantId: text('tenant_id').notNull(),
		providerId: text('provider_id').notNull(),
		authMode: text('auth_mode', { enum: ['oauth2', 'api-key', 'custom'] }).notNull(),
		/** Opaque pointer into the vault. One per grant, never per connection. */
		credentialRef: text('credential_ref').notNull(),
		grantedScopes: text('granted_scopes').notNull().default('[]'),
		/** JSON object of pre-auth values collected from the tenant, e.g. `{"shop":"acme"}`. */
		collectedValues: text('collected_values').notNull().default('{}'),
		/** About the credential: active | error | revoked. */
		status: text('status', { enum: integrationGrantStatuses }).notNull(),
		expiresAt: text('expires_at'),
		refreshAfter: text('refresh_after'),
		createdBy: text('created_by').notNull(),
		createdAt: text('created_at').notNull(),
		updatedAt: text('updated_at').notNull()
	},
	(table) => [
		index('integration_grant_tenant_idx').on(table.tenantId, table.providerId),
		// Cheap now, and the scheduled refresh sweep will need it.
		index('integration_grant_refresh_idx').on(table.refreshAfter)
	]
);

export const integrationConnection = sqliteTable(
	'integration_connection',
	{
		id: text('id').primaryKey(),
		grantId: text('grant_id')
			.notNull()
			.references(() => integrationGrant.id),
		// Denormalized deliberately: the repository contract requires tenant_id in the WHERE clause
		// rather than a check afterwards, and that invariant must not depend on a join.
		tenantId: text('tenant_id').notNull(),
		providerId: text('provider_id').notNull(),
		/**
		 * The vendor's id for this target -- Xero `tenantId`, Shopify shop domain. NOT NULL with a
		 * 'default' sentinel: see the SQLite note below.
		 */
		externalAccountId: text('external_account_id').notNull().default('default'),
		displayName: text('display_name').notNull(),
		/** About the target: active | revoked. */
		status: text('status', { enum: integrationConnectionStatuses }).notNull(),
		createdAt: text('created_at').notNull(),
		updatedAt: text('updated_at').notNull()
	},
	(table) => [
		uniqueIndex('integration_connection_account_idx').on(table.grantId, table.externalAccountId),
		index('integration_connection_tenant_idx').on(table.tenantId, table.createdAt),
		index('integration_connection_provider_idx').on(table.tenantId, table.providerId)
	]
);
```

### Two statuses, different meanings

Do not muddle these. A rejected refresh token invalidates every target under that grant, so it is a
**grant** failure. A single organisation being disconnected at the vendor while the token still works
is a **connection** failure.

A connection is usable only when `grant.status === 'active' && connection.status === 'active'`. Put
that in one named domain function (`domain/connection.ts`) and have the executor call it. Do not
inline the check at each call site.

### SQLite NULL trap — this is the one that will bite

SQLite treats NULLs as **distinct** in a unique index. `UNIQUE(grant_id, external_account_id)` with
`external_account_id` NULL permits unlimited duplicate rows, so the "reconnect reactivates the same
row" behaviour already verified working would silently regress into duplicate connections. Hence NOT
NULL with a `'default'` sentinel for vendors that identify no account. Write a test that inserts the
same pair twice and asserts the constraint fires.

## Target descriptor format

Concrete, so it does not have to be invented. Two worked examples covering both mechanisms.

**Shopify — pre-auth collection, interpolated host:**

```json
{
	"id": "shopify",
	"displayName": "Shopify",
	"version": "1.0.0",
	"baseUrl": "https://{shop}.myshopify.com/admin/api/2024-01",
	"collect": [
		{
			"field": "shop",
			"label": "Shop domain",
			"hint": "acme, from acme.myshopify.com",
			"pattern": "^[a-z0-9][a-z0-9-]*$"
		}
	],
	"auth": {
		"type": "oauth2-authorization-code",
		"authorizationUrl": "https://{shop}.myshopify.com/admin/oauth/authorize",
		"tokenUrl": "https://{shop}.myshopify.com/admin/oauth/access_token",
		"scopes": ["read_products", "read_orders"],
		"clientIdEnv": "INTEGRATION_SHOPIFY_CLIENT_ID",
		"clientSecretEnv": "INTEGRATION_SHOPIFY_CLIENT_SECRET",
		"headers": [{ "in": "header", "name": "X-Shopify-Access-Token", "source": "accessToken" }]
	},
	"rateLimits": { "perSecond": 2, "scope": "connection" }
}
```

**Xero — post-auth discovery, two headers:**

```json
{
	"id": "xero",
	"displayName": "Xero",
	"version": "1.0.0",
	"baseUrl": "https://api.xero.com/api.xro/2.0",
	"auth": {
		"type": "oauth2-authorization-code",
		"authorizationUrl": "https://login.xero.com/identity/connect/authorize",
		"tokenUrl": "https://identity.xero.com/connect/token",
		"scopes": ["offline_access", "accounting.transactions.read"],
		"clientIdEnv": "INTEGRATION_XERO_CLIENT_ID",
		"clientSecretEnv": "INTEGRATION_XERO_CLIENT_SECRET",
		"headers": [
			{ "in": "header", "name": "Authorization", "prefix": "Bearer ", "source": "accessToken" },
			{ "in": "header", "name": "Xero-Tenant-Id", "source": "externalAccountId" }
		],
		"accounts": {
			"url": "https://api.xero.com/connections",
			"idPath": "tenantId",
			"namePath": "tenantName"
		}
	},
	"rateLimits": { "perSecond": 1, "perDay": 5000, "scope": "connection" }
}
```

### What changes in the format

| Change                                    | Replaces                  | Notes                                                                       |
| ----------------------------------------- | ------------------------- | --------------------------------------------------------------------------- |
| `headers: Placement[]`                    | `placement?: Placement`   | Each gains `source`; migrate the 12 mock descriptors, no compat alias       |
| `Placement.source`                        | implicit "the one secret" | `accessToken` \| `externalAccountId` \| credential field \| collected field |
| `{name}` in `baseUrl`                     | fixed string              | Resolved from `collectedValues`, then `externalAccountId`                   |
| `{name}` in `authorizationUrl`/`tokenUrl` | fixed string              | Resolved from `collectedValues` only — nothing else exists pre-auth         |
| `collect: CollectField[]`                 | nothing                   | Rendered as a form before the redirect; validate `pattern` server-side      |
| `auth.accounts`                           | `accountIdPath`           | Keep `accountIdPath` for the token-response case (HubSpot `hub_id`)         |
| `rateLimits`                              | nothing                   | Config only this slice; enforcement is a later DO                           |

`{name}` interpolation must **URL-encode** and must reject any placeholder not resolvable from the
declared `collect` fields, at catalog load time — same class of check as the existing rule that every
path placeholder is a required input property.

### Format boundaries — do not cross these

The existing header comment in `domain/integration-descriptor.ts` stands: **do not grow this format
into a programming language.** The plug-in seam under `adapters/providers/` exists precisely for
vendors needing behaviour. Specifically out of scope for the descriptor: pagination cursors, request
signing, response reshaping, conditional requests, retries. If a vendor needs any of those, it is a
code plug-in and that is the correct answer.

## Catalog as a consumable library

One JSON array does not work as a drop-in target — 27 entries in one file is unreviewable and
unmergeable, and "add the ones you want" should be a file copy.

- Move to `src/lib/config/integrations/<provider-id>.json`, one file per integration, glob-imported
  by `adapters/declarative/catalog.ts`.
- Add a `formatVersion` to each file so the template can reject a descriptor written for a newer
  format with a clear message naming the file.
- Publish a real JSON Schema for the format under `docs/` (or `schemas/`) so library authors can
  validate without running the template, and reference it via `$schema`.

**Keep validation hand-written in `catalog.ts`.** It is deliberate and documented: Cabidela applies a
nested object's `required` even when the property is absent, and descriptors _contain_ JSON Schemas.
The published schema is for external authors; the load-time gate stays as it is. Also keep the
load-time guarantee — a malformed descriptor must fail at module load with the integration named,
never inside one tenant's execution.

## Slices, in order

### 1. Descriptor format

Contract first, because it is the only piece that is expensive to change later.

Touches: `domain/integration-descriptor.ts`, `adapters/declarative/catalog.ts`,
`adapters/declarative/http-provider.ts` (`buildUrl`, `applyCredential` → `applyPlacements`),
`domain/integration-manifest.ts` if `rateLimits` surfaces on the manifest, the 12 files split out of
`src/lib/config/integrations.json`.

Ship with unit tests for: interpolation from each source, unresolvable placeholder rejected at load,
multiple headers applied, URL-encoding of interpolated values.

### 2. Grant/connection split

The spine change. Cheap now — no production data, format not yet published. Expensive in six months.

Touches: `adapters/d1/schema.ts` (+ a new migration via `bun run db:generate`),
`ports/connection-repository.ts` (likely splits into a grant repository plus a connection
repository), `adapters/d1/connection-repository.ts`, `domain/connection.ts` (the browser-safe summary
and the usability function), `application/execute-operation.ts`, `refresh-credentials.ts`,
`revoke-connection.ts`, `reconnect-integration.ts`, `complete-authorization.ts`,
`connect-integration.ts`, `list-connections.ts`, `list-available-operations.ts`, and the
integrations page plus `ui/connection-card.svelte`.

Semantics to get right:

- Refresh operates on a **grant**, once. This also gets the missing per-connection serialization for
  free — one row to lock instead of N racing.
- Revoking a grant revokes its connections and destroys the credential. Revoking a connection
  detaches one target and leaves the credential alone. Both idempotent.
- `complete-authorization.ts` creates one grant, then one connection per discovered account (or one
  `'default'` connection when the vendor identifies none).

### 3. Account selection

User-visible and currently absent: after Xero returns three organisations, sam has to pick which to
connect. The callback presently redirects straight back with a success message, so this is a new
interstitial route plus an action. Depends on slice 2.

### 4. Registrations to D1

Independent of 1–3; can land any time. This was the user's original ask.

`integration_registration` — `provider_id`, `client_id`, `client_secret` (encrypted via the existing
credential vault, so it reuses `INTEGRATION_CREDENTIAL_KEY` and its `key_version` rotation),
timestamps. `provider-loader.ts` swaps its `SecretReader` for a registration lookup; `oauthSecretKeys()`
becomes async. Delete the templated index signatures from `src/env.d.ts` — they were the tell that a
fixed-shape `Env` was holding a variable-length list, and they defeat type checking because any
typo'd key satisfies them. `Env` keeps exactly one integration secret: `INTEGRATION_CREDENTIAL_KEY`.

Note the scale argument, so it is not re-litigated: 1000 customers × 10 vendors is still **10**
registrations. This is hygiene and operability (no redeploy to add a vendor), not a scaling fix.

### 5. Cleanup

- Mock descriptors currently bundle into the deployed Worker (`catalog.ts:1` static-imports the
  committed catalog), and they point at `localhost:4100-4111`. Decide with the user whether they
  become a dev-only seed or stay as the demo catalog — they have said to treat them as if they were
  real integrations, so do not assume deletion.
- `package.json` declares `integration:mock -> scripts/mock-integrations.ts`, which **does not
  exist**. The README now tells a reader to run it. Either write it from
  `docs/test/oauth-connections.json` or remove both references.
- `docs/architecture/using-a-connection.md` is stale and predates all of this.

## Out of scope for this handover

Real, agreed, and deliberately deferred — do not expand into them:

- Per-vendor rate limit **enforcement**. The descriptor carries the config in slice 1; the Durable
  Object that enforces it is later. Copy the shape of `workers/auth-rate-limiter/`.
- Queue adapter for `IntegrationJobDispatcher` (`ports/integration-job.ts` is a port with no adapter,
  and `IntegrationDependencies` does not accept one). No `queues` or `triggers.crons` in
  `wrangler.jsonc` yet.
- Scheduled refresh sweep over `refresh_after`.
- Webhook ingress (`integration-descriptor.ts:152-153` hardcodes `webhooks: false, polling: false`).
- Retention or rollup for `integration_execution`.
- Retry that consumes `retryable` / `retryAfterSeconds` — `http-provider.ts:279-285` produces both
  and nothing reads them.

## Verification

The gate, all four, before handing back:

```
bun run test:unit
bun run check
bun run lint
bun run architecture:check
```

Then the browser. The user's standard is explicit: **never claim work complete without running it in
the browser.**

**Known testing blocker.** The mock fleet returns no `account_id` and exposes no accounts endpoint,
so the Xero-shaped multi-target path **cannot be verified end to end** against it as it stands. The
fleet is the user's and is not in this repo. Do not claim that path verified on the strength of unit
tests, and do not fake an endpoint to make it look verified — tell the user the fleet needs an
accounts endpoint and ask. The single-target path (`'default'` sentinel) is fully testable today.

Running the app: a stranded `workerd.exe` may hold port 8791 and refuse to die. Workaround is
`wrangler dev --config workers/auth-rate-limiter/wrangler.jsonc --port 8792 --local` plus `vite dev`
separately. Vite binds `[::1]` only — use `localhost:5173`, not `127.0.0.1:5173`.

## Decisions worth not re-litigating

Carried forward from `docs/integrations-handover.md`, still true:

- Two sources, one surface. Code plug-ins and JSON descriptors produce the same
  `IntegrationManifest`; a code plug-in wins an id clash.
- App secrets vs tenant secrets. A vendor OAuth registration is the operator's, shared by all
  tenants. Only the resulting tokens are tenant data. Missing app secrets degrade one tile to "not
  configured", never break the catalog.
- One callback URI for every vendor; the provider comes from the stored state.
- State is consumed with `DELETE … RETURNING` — the delete _is_ the single-use lock. Tenant and user
  come from that row, never from the request.
- `callbackUrl` lives in `domain/callback-url.ts`, not in the route. It was a 500 on every
  authorization when it lived in `+server.ts`; `architecture:check` now has a route-imports-route
  rule guarding it.
- A tenant is one user today (`tenantOf()` returns `user.id` in the page server). The user talks
  about "user/integration"; the code says "tenant/integration"; they are the same thing right now,
  and `created_by` already records who connected it.

New, from this session:

- Pre-auth collection and post-auth discovery are **different mechanisms**. Shopify needs the first,
  Xero the second. Do not try to serve both with one field.
- The grant/connection split is required, not stylistic — see the two broken paths above.
- `external_account_id` and the missing descriptor feature are the same concept from two sides. The
  value that distinguishes sam/xero-org-A from sam/xero-org-B _is_ the value the request needs.
- Get the descriptor format right before extracting the external library. Everything else can be
  changed per-project later; the format cannot.

## Working style for this user

- Action over asking. Exhaust files, tests, and logs before asking. Do not present pros/cons lists —
  give a recommendation.
- **Do not widen scope into roadmaps.** The expectation is that the template ships solved so nobody
  refactors it per project. When something is genuinely out of scope, say so in a line and move on;
  do not re-argue it.
- Lead with what changed or what was found. No emoji.
- Never modify `.env`, `.dev.vars`, or credentials files. Confirm before deleting files or any git
  operation. Never push to `main`.
- Five screenshots sit in the repo root from earlier browser verification (`integrations.png`,
`catalog.png`, `search.png`, `oauth-cards.png`, `not-configured.png`). The user has been asked
twice about deleting them and has not answered. Do not delete without asking.
</content>

</invoke>
