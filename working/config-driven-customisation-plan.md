# Config-driven customisation plan

## Goal

Make product-facing choices configurable rather than hard-coded in the UI. The first use case is Billing: a JSON configuration describes the subscription products that should be offered, and the billing page renders one charge card for each enabled offering.

This separates Stripe identifiers and display content from the Vue components. Adding, hiding, reordering, or rewording an offer should normally be a configuration change.

## Billing configuration

Store a versioned configuration file in the application, for example `src/config/billing-plans.json`. It contains only public, client-safe metadata. Stripe secret keys and any permission decisions remain server-side.

Every external payload (including this JSON config, API responses, route data, form submissions, and webhook bodies) must be validated at its boundary with [Cabidela](https://github.com/cloudflare/cabidela). Cabidela validates JSON Schema at runtime; TypeScript interfaces are erased at runtime, so an interface alone cannot protect the application. Keep a JSON Schema next to the corresponding type/interface and ensure they describe the same contract.

```json
{
  "version": 1,
  "currency": "AUD",
  "plans": [
    {
      "id": "starter-monthly",
      "enabled": true,
      "sortOrder": 10,
      "stripe": {
        "productId": "prod_starter",
        "priceId": "price_starter_monthly"
      },
      "card": {
        "name": "Starter",
        "description": "For individuals getting started.",
        "price": 29,
        "interval": "month",
        "cta": "Choose Starter",
        "badge": null,
        "features": ["Feature one", "Feature two"]
      }
    },
    {
      "id": "pro-monthly",
      "enabled": true,
      "sortOrder": 20,
      "stripe": {
        "productId": "prod_pro",
        "priceId": "price_pro_monthly"
      },
      "card": {
        "name": "Pro",
        "description": "For growing teams.",
        "price": 79,
        "interval": "month",
        "cta": "Choose Pro",
        "badge": "Most popular",
        "features": ["Everything in Starter", "Feature three"]
      }
    }
  ]
}
```

`priceId` is the authoritative value passed to the server when a customer selects a plan. `productId` is retained for traceability and Stripe administration; checkout should not infer a price from the product ID.

## UI flow

```text
billing-plans.json
        |
        v
config loader + validation
        |
        v
enabled plans, ordered by sortOrder
        |
        v
Billing page -> charge-card list -> selected priceId
        |
        v
server checkout endpoint -> Stripe
```

## Data-contract and validation pattern

Use `@cloudflare/cabidela` as the runtime validator. Define the contract in the types/interfaces area (for example `src/types/billing.ts`) and keep its JSON Schema in `src/schemas/billingPlan.schema.ts`. The config loader must validate the parsed JSON before it is available to the Billing page; API handlers must separately validate their request bodies.

```ts
// src/types/billing.ts
export interface BillingPlan {
  id: string
  enabled: boolean
  sortOrder: number
  stripe: { productId: string; priceId: string }
  card: {
    name: string
    description: string
    price: number
    interval: 'month' | 'year'
    cta: string
    badge: string | null
    features: string[]
  }
}
```

```ts
// src/schemas/billingPlan.schema.ts
import { Cabidela } from '@cloudflare/cabidela'

export const billingPlansValidator = new Cabidela({
  type: 'object',
  additionalProperties: false,
  required: ['version', 'currency', 'plans'],
  properties: {
    version: { const: 1 },
    currency: { type: 'string', pattern: '^[A-Z]{3}$' },
    plans: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'enabled', 'sortOrder', 'stripe', 'card'],
        properties: {
          id: { type: 'string', minLength: 1 },
          enabled: { type: 'boolean' },
          sortOrder: { type: 'integer', minimum: 0 },
          stripe: {
            type: 'object', additionalProperties: false,
            required: ['productId', 'priceId'],
            properties: {
              productId: { type: 'string', pattern: '^prod_' },
              priceId: { type: 'string', pattern: '^price_' }
            }
          }
        }
      }
    }
  }
})
```

The abbreviated schema above illustrates the pattern; the production schema must include every `card` field. Call `billingPlansValidator.validate(config)` immediately after parsing. It returns for valid data and throws for invalid data, so catch and turn failures into a safe, observable configuration error. Validate cross-record business rules not naturally expressed in JSON Schema—such as unique plan IDs and price IDs—in a follow-up function.

The Billing page should:

1. Load and validate the config once.
2. Filter to `enabled: true` and sort by `sortOrder`.
3. Render a reusable `BillingPlanCard` for each plan.
4. Send only the selected `priceId` to a server checkout endpoint.
5. Show a clear fallback if no plans are available or the configuration is invalid.

## Implementation plan

1. Add `src/config/billing-plans.json` and a small loader module (`src/config/billingPlans.js`).
2. Add `@cloudflare/cabidela`, define the Billing config interface/type plus co-located JSON Schema, and validate JSON at the loader boundary. Add cross-record checks for unique plan IDs, unique Stripe price IDs, non-negative prices, and supported intervals.
3. Add a `BillingPlanCard` component that accepts the `card` display data and emits the selected `priceId`.
4. Add the Billing view that maps validated config to cards; no plan names, prices, or Stripe IDs should be embedded in the view.
5. Implement (or connect) a server endpoint that accepts an allow-listed `priceId`, creates the Stripe Checkout Session, and returns its URL/session ID.
6. Add tests for config validation, disabled-plan filtering, sort order, card rendering, and the checkout request payload.
7. Document the editing workflow: create the Stripe product/price first, copy its IDs into the config, review, deploy, and verify checkout in Stripe test mode.

## Guardrails

- Never include Stripe secret keys in JSON or client code.
- Treat client-supplied `priceId` as untrusted: the server must verify it against an allow-list before creating checkout.
- Apply the same Cabidela boundary validation to all untrusted data—not just billing config—and reject unknown fields (`additionalProperties: false`) where forward compatibility is not required.
- Use Stripe Price IDs for purchases; do not trust the configured display price to charge a customer.
- Keep plan IDs stable for analytics, migrations, and existing subscriptions.
- Add a `version` field now so future config migrations are explicit.
- If regional pricing or experiments are needed later, add eligibility fields (for example `countries`, `audiences`, or `featureFlag`) rather than duplicating components.

## Open decisions

- Whether the JSON is bundled with the app, fetched from an authenticated API, or managed by a CMS.
- Whether display prices should be sourced live from Stripe to prevent copy drift.
- How annual plans, trials, coupons, tax-inclusive pricing, and existing-customer upgrades should appear.
- Which roles can edit and publish the configuration, if it moves beyond source control.

## Definition of done

The billing UI is generated from validated configuration, a disabled plan does not render, changing card content or ordering requires no component code change, and checkout can only create sessions for server-approved Stripe prices.
