# Billing module

This bounded context owns money: what may be bought, what a payment grants, and what a user is
therefore allowed to do. It is the reference implementation of the architecture in
`docs/architecture/README.md` — if you are adding a feature and want a worked example of
`domain -> application -> ports -> adapters -> ui`, read this module and
`docs/architecture/adding-a-feature.md`.

## Language

| Term            | Meaning                                                                            |
| --------------- | ---------------------------------------------------------------------------------- |
| **Plan**        | A recurring subscription (`pro`, `team`). Grants features while active.            |
| **Product**     | A one-off purchase. Either an **unlock** (grants features forever) or **credits**. |
| **Feature**     | A capability (`api.access`). Call sites check features, never plan ids.            |
| **Entitlement** | The derived answer to "may this user do X", folded from subscription + purchases.  |
| **Credit**      | A spendable unit. Held as an append-only ledger; the balance is the sum.           |

## The rules that matter

**The catalog is code.** `domain/catalog.ts` declares every plan and product, including which
features it grants and which environment variable (`BILLING_PRICE_*`) holds its provider price id.
Adding a plan means editing that one file and setting its key — there is no table to seed. Provider
price ids never appear in the domain; the catalog names a vendor-neutral env key and the payment
adapter resolves it.

**Entitlements are derived, never stored.** `domain/entitlement.ts` is the only thing that decides
access. There is no `has_pro` column to fall out of sync, and a subscription and a lifetime unlock
are indistinguishable to a call site by design.

**Nothing is granted outside a webhook.** Reaching the success URL does not mean a payment cleared.
`application/apply-billing-event.ts` is the only writer of entitlements, and it is idempotent:
Stripe delivers at-least-once, so every event id is claimed before work begins and released if that
work fails.

**Stripe exists only in `adapters/stripe/`.** The domain and application layers do not import the
SDK, do not know an event type, and would not change if the provider did. `architecture:check`
enforces this — see `scripts/check-architecture.ts`.

## Configuration

Billing reads state with no Stripe configuration at all: the pricing page renders and entitlement
checks answer `false` on a fresh clone. Only checkout, the portal, and webhooks require keys.

```sh
STRIPE_SECRET_KEY=sk_test_...
STRIPE_WEBHOOK_SECRET=whsec_...     # stripe listen --forward-to localhost:5173/api/billing/webhook
BILLING_PRICE_PRO=price_...         # one per catalog entry; see domain/catalog.ts
```

## Known limits

`spendCredits` reads the balance and then appends, so simultaneous spends can both pass a check only
one should. The ledger keeps the arithmetic sound (the balance goes negative rather than a write
being lost). If credits map to real money owed to a third party, serialize spends per customer
through a Durable Object, as `auth/adapters/cloudflare/auth-rate-limiter.do.ts` does for rate limits.
