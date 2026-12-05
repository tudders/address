---
fact: billing/payment-grants
owner: billing
---

# Payment grants

## Fact

Access and credits are granted from verified payment events, never from reaching a checkout success
page, and replaying the same provider event does not grant them twice.

## Examples

- Given checkout has started, when the user returns through its success URL, no entitlement changes.
- Given a verified subscription event, the corresponding plan features are reflected in the derived
  entitlement.
- Given a verified one-off purchase event, its unlock or credits are granted exactly once.
- Given an already-claimed event is delivered again, processing has no additional effect.

## Known follow-up

The current Stripe mapper handles `checkout.session.completed` but does not yet distinguish a paid
Checkout Session from a delayed payment still in progress, nor handle
`checkout.session.async_payment_succeeded`. Before delayed payment methods are enabled, extend the
mapper and its tests so credits or access are granted only after payment has succeeded. The checkout
success URL remains presentation only.

## Contract anchors

- Product vocabulary: `src/lib/modules/billing/domain/catalog.ts` and `entitlement.ts`
- External capability: `src/lib/modules/billing/ports/billing-gateway.ts`
- Event behaviour: `src/lib/modules/billing/application/apply-billing-event.ts`
- Proof: `src/lib/modules/billing/application/apply-billing-event.test.ts` and domain tests
