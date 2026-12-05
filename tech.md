# Starter Culture — Architecture

## Shape

This is a SvelteKit application deployed as a Cloudflare Worker. It begins with a public landing page, passwordless login, a protected application shell, and generated placeholder navigation. Use the `project-identity` skill before product work to establish purpose, people, product language, anti-goals, journeys, and loose design direction. Styling, modelling, behavioural facts, domain contracts, and proof follow as execution work.

Every route is server-side rendered on the Worker and hydrated in the browser — no prerendering,
no `ssr = false` (see `docs/architecture/decisions/0002-ssr-with-client-hydration.md`). Server load
functions read bindings and session state; components must render safely on the server.

Build vertical slices end to end inside bounded-context modules. The enforceable dependency rules and
extension protocol live in `docs/architecture/README.md`; integration providers additionally follow
`docs/architecture/integrations-at-scale.md`.

Product modules live in `src/lib/modules/<context>` and expose only `client.ts` and `server.ts`. Routes
are thin protocol adapters. Platform primitives contain no product behavior, and `composition` is the
only layer that assembles multiple modules.

Every form, JSON body, and query payload is validated at the route boundary with a JSON Schema via
`$lib/shared/validation` before a use case is called. Cabidela remains quarantined inside that
Workers-safe wrapper. Signature-verified webhook bodies stay raw and are the sole exception.

## Platform

- SvelteKit, Svelte 5, runes-only
- Cloudflare Workers through `@sveltejs/adapter-cloudflare`
- `worker.js` wraps the generated SvelteKit Worker and exports Durable Object classes
- D1 for relational state
- KV for session acceleration, flags, and ephemeral state
- R2 for files and media
- Durable Objects for per-entity coordination
- Workers AI for product-specific AI features; never invoke it incidentally in local tests
- Wrangler for local bindings, generated types, migrations, builds, and deployment
- Miniflare through tests for isolated local platform behavior

## Data

Drizzle targets D1. Each module owns its tables; `src/lib/composition/database-schema.ts` is the schema
composition root used by Drizzle Kit. Infer row types from the owning module schema.

Rules:

1. Index hot `WHERE`, `JOIN`, and `ORDER BY` paths; prefer useful composite indexes.
2. Project explicit columns. Do not use `SELECT *` in application code.
3. Paginate lists; prefer keyset pagination for hot tables.
4. Batch related reads and prevent N+1 queries.
5. Preserve sargability; do not wrap indexed predicate columns in functions.
6. Inspect `EXPLAIN QUERY PLAN` before merging a query over material data volume.

Generate SQL with Drizzle and apply it with Wrangler. Never push schemas directly to production.

## Authentication

Better Auth is an adapter under `src/lib/modules/auth`. It is created per request because D1 and KV
arrive through the request platform. `hooks.server.ts` imports the auth module's public server entry,
then attaches the instance and hydrated session to locals. The explicit `/api/auth/*` route delegates
to that instance.

- Passwordless email OTP; no email/password hashing on the free Worker tier
- OTP records hashed and persisted in D1
- Session acceleration in KV
- Atomic rate-limit consumption in a Durable Object to prevent concurrent bypasses
- Cloudflare Email Service binding delivery; local development logs the code
- Turnstile on the OTP-send endpoint when its secret is present
- Optional Google OAuth when both provider credentials are present
- `tooling/better-auth/schema-config.ts` exists only for schema generation through local libSQL

Production must define `APP_ENV=production`; missing auth secrets then fail closed.

## Integrations

External providers implement the versioned integrations contract. Provider metadata and executable
registries are generated separately so the web/control plane never bundles every vendor SDK. Use
`bun run integration:new <provider-id>`; manual provider layouts and switch statements are forbidden.
Queues provide backpressure and retry, Workflows handle durable multi-step syncs, and Durable Objects
are used only when a connection requires serialized coordination.

## UI

Tailwind v4 provides semantic tokens in `src/routes/layout.css`. Owned shadcn-svelte primitives live
under `src/lib/components/ui`; business UI belongs to its module's `ui` directory. Routes compose
module public entries rather than owning workflows.

## Testing and delivery

TDD is the default: red, green, refactor.

- Vitest for unit tests
- Miniflare for KV, D1, R2, and Durable Object integration
- Playwright for landing, auth boundary, OTP sign-in, shell hydration, and sign-out
- GitHub Actions for formatting, lint, types, unit/platform tests, and browser tests
- Manual production workflow for Worker deployment and remote D1 migration

A feature is not complete until checks pass and its user-visible behavior has been exercised in a browser.

## Context discipline

Repository skills live under `.agents/skills` and opt out of implicit invocation. Use `.agents/SKILLS.md` to select only the skill relevant to the current task.
