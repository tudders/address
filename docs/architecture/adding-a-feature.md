# Adding a feature

`billing` is the reference implementation. Every rule in `README.md` is visible in it, so when the
prose and the code disagree, follow the code. Read these seven files in order and the pattern is the
whole architecture:

```text
src/lib/modules/billing/
  domain/catalog.ts               1. what exists, in the product's own words
  domain/entitlement.ts           2. the rule, as a pure function
  ports/billing-gateway.ts        3. what the outside world must provide
  application/start-checkout.ts   4. the use case, wiring 1-3 together
  adapters/stripe/                5. the vendor, quarantined
  ui/pricing-table.svelte         6. module-owned presentation
  server.ts                       7. the only door in
src/routes/app/settings/billing/+page.server.ts   the route: protocol translation, nothing else
```

## The six steps

**1. Name it in the domain.** Add the value and its invariant as pure TypeScript. No SDK, no
database, no framework. `domain/entitlement.ts` decides who may do what and imports nothing but
other domain files — which is exactly why it is testable in nine lines
(`domain/entitlement.test.ts`) and why swapping Stripe for Paddle would not touch it.

**2. Write the test first.** Domain tests need no mocks because domain code has no dependencies.

**3. Declare what you need from the world as a port.** `ports/billing-gateway.ts` says "something
must be able to create a checkout session" without saying who. Ports are interfaces in domain
language: `providerCustomerId`, not `stripeCustomerId`.

**4. Write the use case.** `application/*.ts` takes its dependencies as an argument
(`application/dependencies.ts`) and calls ports. It may import `domain` and `ports`, never
`adapters` or `ui`. This is what makes `apply-billing-event.test.ts` able to test the entire webhook
path in memory against a fake repository, with no Stripe and no database.

**5. Implement the port in an adapter.** `adapters/stripe/` is the only place `import Stripe` is
legal. `adapters/stripe/mapper.ts` translates Stripe's vocabulary into domain events so that no
Stripe type escapes the folder. `adapters/d1/schema.ts` owns the module's tables — register them in
`src/lib/composition/database-schema.ts` and run `bun run db:generate`.

**6. Expose the smallest surface, then adapt and validate the protocol.** `server.ts` composes the
adapters and exports use cases; `client.ts` exports only browser-safe domain values and UI. Routes
import those two files and nothing deeper. Every form, JSON body, or query payload is validated in
the route with a JSON Schema through `createValidator` from `$lib/shared/validation` before it
reaches a use case. Keep the schema beside the route, derive its enums and limits from the module's
`client.ts`, and return `fail(400, { message })` when it fails. Never import Cabidela directly or
move request schemas into a domain/application layer. Signature-verified raw webhook bodies are the
exception because parsing first would break verification. `routes/app/settings/billing/+page.server.ts`
shows the reference form-validation flow and then turns the valid request into a redirect — no
business logic reaches it.

Then run `bun run architecture:check`. It fails CI on every rule above, so you do not have to
remember them.

## Receiving a webhook

`webhooks` is the reference slice for inbound webhooks, the same way `billing` is for a feature.
First decide who owns the event, because that decides where the code goes:

- **An event an existing capability reacts to** belongs to that module as an adapter — Stripe events
  are `billing`'s, handled by `adapters/stripe/` and `/api/billing/webhook`, and never touch the
  `webhooks` module.
- **A provider plug-in at integration scale** gets a `webhook.ts` inside its provider package; see
  `integrations-at-scale.md`.
- **Everything else** — an inbound callback you need verified and durably recorded — follows the
  `webhooks` module. Read it in this order:

```text
src/lib/modules/webhooks/
  domain/source.ts                 1. the source catalog: who may deliver, which env key signs it
  domain/delivery.ts               2. what a recordable delivery is, as a pure rule
  ports/webhook-verifier.ts        3. "something must prove these bytes came from the source"
  application/receive-webhook.ts   4. verify -> admit -> record, idempotently
  adapters/hmac/                   5. the signing scheme, quarantined
  adapters/d1/                     6. the record; its unique index IS the idempotency check
  server.ts                        7. the only door in
src/routes/api/webhooks/[source]/+server.ts   the route: raw body in, status code out
src/routes/app/webhooks/+page.svelte          the read side: module-owned delivery log
```

The steps to add a new source: declare it in `domain/source.ts` with the env key that holds its
secret, add that key to `src/env.d.ts` and `.dev.vars.example`, and set the secret. If the source
signs like the test source (hex HMAC-SHA256 over the raw body), that is the whole change — the
route and use case are already source-generic. A source with its own scheme also gets its own
adapter implementing `ports/webhook-verifier.ts`, resolved in `server.ts`.

Webhook routes follow three rules the billing webhook also demonstrates:

1. **Raw body, always.** The signature covers the exact bytes sent, so the route calls
   `request.text()` and hands the string over unparsed. This is the one sanctioned exception to
   route-boundary schema validation; parsing happens in the verifying adapter, after verification.
2. **Idempotent by insert, not by read.** Senders deliver at-least-once. The delivery id is claimed
   by a conditional insert (`billing_webhook_event` in billing, the `(source, delivery_id)` unique
   index in webhooks), never by a lookup followed by a write.
3. **Permanent failures answer 400, transient ones 500.** A bad signature or malformed body will
   never succeed, so 400 stops the sender retrying. A database blip deserves the retry, so it
   answers 500 — which idempotency makes safe.

Verify the slice end to end with `bun run webhook:send`, which signs a sample payload and POSTs it
to `/api/webhooks/test`; the delivery appears at `/app/webhooks`.

## What the checker enforces

| Rule                                                           | Why it exists                                                        |
| -------------------------------------------------------------- | -------------------------------------------------------------------- |
| `domain`/`application`/`ports` may not import a vendor SDK     | Otherwise `stripe` ends up inside a pricing rule and can never leave |
| `domain` may not import outward                                | The core must not depend on its own delivery mechanism               |
| `application` may not import `adapters` or `ui`                | Use cases stay testable without a database or a browser              |
| Cross-module imports go through `client.ts` / `server.ts` only | Modules have a front door, not a hundred entry points                |
| Routes may not reach past a module's public entry              | Routes are adapters, not a place for logic                           |
| Structured route payloads use `$lib/shared/validation`         | Invalid input never reaches a use case                               |
| `platform`/`shared` may not import a module                    | Primitives must not depend on product                                |
| Every module has `README.md`, `client.ts`, `server.ts`         | A module states its own scope                                        |

## Choosing where a feature goes

Ask what owns the **language and lifecycle**, not what owns the screen.

- Does an existing module already speak this language? Extend it.
- Is it a new capability with its own vocabulary and its own reasons to change? New module.
- Is it a third-party system you call? It is **not** a module — it is a provider inside
  `integrations` (`bun run integration:new <id>`) or an adapter inside the module that owns the
  capability. Stripe is an adapter of `billing`; it is not a `stripe` module.
- Is it a runtime primitive with no product rules (a database client, a queue)? `platform`.

Never create a vendor-named module, a `services/` directory, or a `helpers/` bucket. If a thing does
not fit, the bounded context is wrong — not the architecture.
