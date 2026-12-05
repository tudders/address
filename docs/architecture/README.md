# Architecture rules

This repository is a domain-oriented modular monolith with explicit scale-out seams. A module owns a
business capability; platform code supplies runtime primitives; SvelteKit routes only adapt HTTP and
compose module-owned UI.

**The `billing` module is the reference implementation.** These rules are abstract; that module is
not. See `adding-a-feature.md` for a walkthrough of it, and prefer copying its shape to interpreting
this document.

Settled platform choices live in `decisions/` as ADRs — e.g.
[Workers, not Pages](decisions/0001-deploy-on-workers-not-pages.md) and
[SSR + client hydration](decisions/0002-ssr-with-client-hydration.md).

## Canonical layout

```text
src/lib/
  modules/<bounded-context>/
    domain/       Pure business language and invariants
    application/  Use cases; depends on domain and ports
    ports/        Interfaces required by application behavior
    adapters/     Better Auth, D1, APIs, queues, email, and other implementations
    ui/           Module-owned Svelte presentation
    client.ts     Only public browser-safe entry point
    server.ts     Only public server entry point
    README.md     Scope, language, and ownership
  platform/       Cloudflare/database primitives with no product rules
  shared/         Stable primitives shared by multiple modules; never imports modules
  composition/    The only place allowed to assemble multiple modules and platform adapters
src/routes/       Thin SvelteKit adapters; imports module client.ts/server.ts only
tooling/          Build-time generators and vendor CLIs
```

Dependencies point inward: `ui -> application -> domain`, while adapters implement ports. Domain,
application, and ports code never imports a vendor SDK — `architecture:check` fails the build on it, so
a vendor stays quarantined in `adapters/` where it can be replaced. App-wide code (`shared`,
`platform`, `components`, routes, module `ui/`, and a module's `client.ts`/`server.ts` barrels) may
not import one either: a vendor client shared across the app both ships an SDK to the browser and
merges accounts that must stay separate. The result is that `adapters/` is the only place in the
repository a vendor SDK appears — a module constructs its vendors there and re-exports the result
through `server.ts`. A module also has exactly the five layers above and no other top-level
directory, since an off-layout directory silently escapes every rule keyed on a layer name.
Cross-module imports use only another module's `client.ts` or `server.ts`.

`bun run dev` starts Vite and the auxiliary auth rate-limit Worker together. Wrangler's platform
proxy requires Durable Objects to use an external `script_name`; production keeps the same class
inside the deployed application Worker.

## Rendering: SSR + client hydration

Every route is server-side rendered on the Worker and hydrated in the browser
([ADR 0002](decisions/0002-ssr-with-client-hydration.md)). Server load functions read bindings and
`event.locals`; the client hydrates the rendered markup and adds interactivity with runes.

- Do not set `prerender = true` (no route today can — they all depend on session or bindings) or
  `ssr = false`; either exception needs an ADR-level reason.
- Components must be SSR-safe: browser APIs only in `onMount`, `$effect`, or behind `browser`.
- Server render and first client render must match — no random or timezone-dependent output during
  render, no per-request state in module scope.

### The document is rendered once — never refresh it

The server render is the app's starting frame, not something to re-request. Once the page is
hydrated, every navigation and every data refresh goes through the SvelteKit router. A full-page
refresh discards the hydrated state, re-runs every layout load, re-pays the Worker round trip, and
flashes the shell — it is the one thing progressive enhancement exists to avoid. It is also a
symptom: reaching for a reload almost always means state was mutated somewhere the router does not
know about.

Banned in `src/` — `architecture:check` fails on each:

| Never                                          | Instead                                                     |
| ---------------------------------------------- | ----------------------------------------------------------- |
| `location.reload()`                            | `invalidate('app:thing')`, or `invalidateAll()`             |
| `location.href = …`, `location.assign/replace` | `goto(resolve('/path'))` from `$app/navigation`             |
| `data-sveltekit-reload` on a link or form      | plain `<a href>` — the router already handles it            |
| `<meta http-equiv="refresh">`                  | a load function plus `invalidate`                           |
| a raw `<form method="POST">`                   | `<SubmitForm>` from `$lib/components/ui/form`               |
| `<Button type="submit">` inside a `SubmitForm` | `<SubmitButton>` — only it reads the form's in-flight state |

The no-JavaScript path is the exception that proves the rule: a form action must still work when
hydration never happens, so keep the server action and the plain `<form>` markup. `use:enhance`
upgrades that same form in the browser; it does not replace it with `fetch`. Likewise a server
action's `redirect(303, …)` to an in-app route is fine — `enhance` follows it client-side.

### Every send or fetch shows the user it is working

**Any action the user waits on disables its trigger and shows a spinner.** A live button during a
write invites a second click, and on these actions that means a second invitation or a second
checkout session.

- **A form** uses `<SubmitForm>` and `<SubmitButton>` from `$lib/components/ui/form`. SvelteKit has
  no built-in pending state for an action, so `SubmitForm` tracks it once — with the `use:enhance`
  above — instead of every form hand-rolling a flag. State is per form instance, so a Remove button
  inside `{#each}` spins without freezing the other rows.
- **Anything else** — sign-out, a client-side auth call — passes `loading` to `Button` directly. It
  renders `<Spinner>` (shadcn-svelte) and sets `disabled` and `aria-busy` together; a spinner that
  still accepts clicks is decoration.

The label does not change while loading: swapping it to "Saving…" resizes the button under the
cursor and discards the word that said what would happen.

`architecture:check` fails a raw POST form and a plain `Button type="submit"` inside a `SubmitForm`.
`tests/e2e/submit-feedback.e2e.ts` holds an action open and asserts three rapid clicks send one POST.

### Sections stream inside `/app`; public routes await

A page under `/app` is a set of sections, not one blocking unit
([ADR 0003](decisions/0003-sections-own-their-data.md)). A server load awaits only what the shell
needs to paint and returns everything else as an unawaited promise, which the owning section
renders behind `{#await}` with a skeleton. Sections resolve independently and in parallel; one slow
section never holds up a fast one.

- **Public routes stay fully awaited** — the landing page, `/login`, `/invitations/[id]`. Streamed
  promises resolve through inline scripts, so a streamed section is blank without JavaScript. The
  app must stay reachable, sign-innable, and usable without it. That guarantee ends at `/app`.
- **Shared data is loaded once**, in the root layout, and read from context — user, active
  organisation, entitlements, navigation. A section that refetches shared data for itself is the
  bug this rule exists to prevent.
- **Authorisation is free or it is wrong.** Identity and role come from the cookie cache once per
  request in `hooks.server.ts`; permission decisions are `roleHasPermission(role, permissions)`,
  synchronous and in-memory. A per-section authorisation round trip multiplies by section count —
  three sections proving the same identity three times.
- **A section owns its failures.** One section erroring shows an error in its own place while its
  siblings render; it does not become a whole-page 500.

The audience is global, so data locality follows the same logic: reads are served from D1 replicas
via the Sessions API and batched so a section costs one round trip. Smart Placement is not the
lever — it moves the Worker to the database and taxes every user who is not near it, and it works
against replication rather than with it.

**Handing off to a third party is the one unenhanced form.** When an action's success path is a
redirect to another host — Stripe Checkout, the billing portal, an OAuth authorize URL — leaving the
app is the intended outcome, and `use:enhance` actively breaks it: `applyAction` routes the redirect
through `goto`, which refuses external URLs. Those forms pass `external` to `SubmitForm`, which drops
the enhancement, keeps the pending feedback — leaving is the slowest thing a submit here ever does —
and emits `data-external-handoff` so the intent is declared rather than inferred from a missing
directive. See `src/lib/modules/billing/ui/pricing-table.svelte` and
`src/lib/modules/integrations/ui/provider-card.svelte`. It is not a general escape hatch — an action
that returns data or redirects in-app is enhanced.

After a client-side auth change the layout data is stale and `goto()` alone will not re-run it; use
`await goto(target, { invalidateAll: true })` rather than a reload (see
`src/lib/modules/auth/ui/login-page.svelte`).

## Validate every inbound payload

Every route that receives user-supplied structured data must validate it with a JSON Schema at the
route boundary before calling a use case. This includes form data, JSON request bodies, and query
payloads. Use `createValidator` and, for forms, `formDataToObject` from
`$lib/shared/validation`. Routes must never import `@cloudflare/cabidela` directly; the shared
wrapper is the only vendor boundary and is safe in the Workers runtime.

Schemas belong beside the endpoint because payload validation is protocol translation. Domain
invariants still belong in the owning module's `domain/` layer and must not be replaced by request
validation. Derive enum values and limits from browser-safe values exported through a module's
`client.ts` so schemas do not drift from the domain. Invalid payloads return
`fail(400, { message })` before application code runs.

The exception is a signature-verified webhook whose signature covers the raw request bytes. Pass
that body to the provider adapter unchanged; parsing or schema-validating it first can invalidate
signature verification. See `.agents/skills/cabidela-validation/SKILL.md` and the billing checkout
action for the canonical patterns.

## Receiving webhooks

Ownership first: an event an existing capability reacts to belongs to that module as an adapter
(Stripe events are `billing`'s), and a provider plug-in's webhook belongs inside its
`integrations` package. Any other inbound callback follows the `webhooks` module, the reference
slice for receiving: a source catalog in the domain naming each sender's secret env key, a verifier
port with the signing scheme quarantined in an adapter, and a D1 record whose unique
`(source, delivery_id)` index makes recording idempotent under at-least-once delivery.

Every webhook route obeys the same three rules regardless of module: hand the raw `request.text()`
body to the adapter unparsed (the validation exception above); deduplicate by conditional insert on
the sender's delivery id, never by read-then-write; and answer 400 for permanent failures (bad
signature, malformed body) but 500 for transient ones so the sender's retry — made safe by
idempotency — can succeed. The walkthrough in `adding-a-feature.md` covers adding a new source.

## Integrations

User-configurable third-party systems (Xero, Google Photos, GitHub, OpenRouter) live in the
`integrations` bounded context as provider plug-ins, never as vendor-named modules. Two separate
journeys keep it predictable: `integrations-at-scale.md` covers **adding a provider**, and
`using-a-connection.md` covers **using a connection** from a product module — supplying a
`connectionId`, never credentials or a vendor client.

What decides the placement is **whose account the credential belongs to**, not which vendor it is:

- **Operator-owned** — the single account this app runs on, provisioned once, held in a Worker
  secret. It is infrastructure, so it is an adapter of the module owning the capability.
- **Tenant-owned** — one account per customer, connected at runtime, held encrypted in the credential
  vault, revocable by them. It is tenant data with a lifecycle, so it is a provider plug-in.

One vendor is routinely both, and the two are unrelated code. Stripe is `billing`'s payment processor
(operator-owned, behind `BillingGateway`) _and_ can be an integrations provider supplying
`finance.read` when the product reads a customer's own Stripe data. Do not merge the two clients; the
capability is called `finance.read` rather than `billing.read` precisely so the tenant-facing
direction is not confused with the `billing` module.

## Adding behavior

1. Decide which bounded context owns the language and lifecycle. Do not create a vendor-named module.
2. Add or change a domain value and its tests.
3. Add an application use case and define any required port.
4. Implement the port in an adapter.
5. Expose the smallest surface from `client.ts` or `server.ts`.
6. Keep routes limited to protocol translation and composition; validate every form, JSON body, or
   query payload there with the shared Cabidela wrapper.
7. Run `bun run architecture:check`; architectural violations fail CI.

Create a new bounded context only when its lifecycle and language are independent. Do not put product
behavior into `shared`, `platform`, routes, or a generic `services` directory.
