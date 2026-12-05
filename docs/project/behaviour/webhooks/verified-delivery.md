---
fact: webhooks/verified-delivery
owner: webhooks
---

# Verified webhook delivery

## Fact

An inbound delivery is recorded only after its original bytes pass source-specific verification, and
redelivery of the same source delivery id is harmless.

## Examples

- Given an invalid signature, the delivery is rejected and nothing is recorded.
- Given valid raw bytes, the adapter translates them into vendor-neutral delivery facts after
  verification.
- Given the same source and delivery id arrives again, the repository records it once.
- Given a permanent verification or payload failure, the endpoint answers 400; transient storage
  failure answers 500 so a safe retry can occur.

## Contract anchors

- Domain facts: `src/lib/modules/webhooks/domain/delivery.ts`
- Verification port: `src/lib/modules/webhooks/ports/webhook-verifier.ts`
- Receive behaviour: `src/lib/modules/webhooks/application/receive-webhook.ts`
- Proof: `src/lib/modules/webhooks/domain/delivery.test.ts` and
  `application/receive-webhook.test.ts`
