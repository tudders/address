# Webhooks module

This bounded context owns inbound webhooks: proving a delivery came from a known source, recording
it exactly once, and keeping a faithful account of what arrived. It is the reference slice for
_receiving_ a webhook — read it together with `docs/architecture/adding-a-feature.md`.

What the product eventually _does_ with a delivery is deliberately out of scope. A payment event
belongs to `billing` (which has its own Stripe webhook adapter and does not go through this module);
a provider event at 100-provider scale belongs to `integrations`. This module is for webhooks whose
job is to be received — and it is the worked example of the receive pattern those modules share.

## Language

| Term            | Meaning                                                                                        |
| --------------- | ---------------------------------------------------------------------------------------------- |
| **Source**      | An outside system allowed to deliver webhooks. Declared in `domain/source.ts`.                 |
| **Delivery**    | One verified webhook: the raw payload plus the sender's id, type, and receipt time.            |
| **Delivery id** | The sender's identifier for a delivery. Redeliveries reuse it — that is how they are detected. |
| **Verifier**    | A source's signing scheme, behind `ports/webhook-verifier.ts`.                                 |

## The rules that matter

**The source catalog is code.** `domain/source.ts` declares every source and names the environment
variable holding its signing secret, exactly as billing's catalog names Stripe price keys. Adding a
source means editing that one file and setting its key; secrets never appear in the domain.

**Verify before parsing.** The signature covers the raw request bytes, so the route hands the exact
body to the module untouched — no `request.json()`, no schema validation first. This is the one
sanctioned exception to the "validate every inbound payload" rule, and the HMAC adapter is the only
place the body is parsed.

**Recording is idempotent by construction.** Senders deliver at-least-once. The unique index on
`(source, delivery_id)` makes the insert itself the duplicate check: a redelivery fails to insert
and is answered with the same success status as the original, so the sender stops retrying.

**Failures split into permanent and transient.** A bad signature or a malformed body is permanent —
the route answers 400 and the sender stops resending bytes we will never accept. A database blip is
transient — the route answers 500 so the sender retries, and idempotency makes that retry safe.

**The signing scheme is an adapter.** `adapters/hmac/` implements the test source's scheme
(hex-encoded HMAC-SHA256 over the raw body, compared in constant time by Web Crypto). A real
provider with an SDK verifier would be a sibling adapter behind the same port.

## Configuration

Listing recorded deliveries requires no configuration. Receiving requires the source's secret:

```sh
WEBHOOK_TEST_SECRET=any-shared-secret-you-choose
```

Send a signed test delivery to a running app:

```sh
bun run webhook:send                # signs a sample payload and POSTs it
bun run webhook:send '{"id":"evt_42","type":"demo.event","hello":"world"}'
```

Or by hand: hex-encode HMAC-SHA256(secret, body) into the `x-webhook-signature` header and POST the
body to `/api/webhooks/test`. The JSON body must carry a string `id` (the delivery id) and `type`.

## Known limits

This module records deliveries; it does not fan them out. If a delivery must trigger work, keep the
route's job to verify-and-acknowledge and hand the recorded delivery to the owning module — at
scale, via a Queue, as `docs/architecture/integrations-at-scale.md` describes. Payloads are capped
at 64 KiB (`deliveryLimits`); a sender with more data should push a reference, not the data.
