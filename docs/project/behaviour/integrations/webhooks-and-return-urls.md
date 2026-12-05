---
fact: integrations/webhooks-and-return-urls
owner: integrations
status: planned
---

# Integration webhooks and return URLs

## Intended fact

A provider webhook is verified from its original bytes, admitted once, and handed to durable
processing without exposing credentials. A provider redirect returns only to a configured app origin
and to a safe, state-bound app-relative path.

## Current status

The connection OAuth callback and the billing Stripe webhook exist. The integration-provider webhook
contract is not yet an executable vertical slice: no generic ingress route, receipt store,
deduplication, queue handoff, or provider with webhooks enabled exists yet.

## Required follow-ups

- Add one generic integration webhook ingress route and application use case. It must read raw bytes
  once, verify before parsing, deduplicate by the provider delivery id, durably enqueue a
  credential-free job, and acknowledge only after the enqueue succeeds.
- Replace the provider webhook port's two `Request` methods with a single raw-body-and-headers input.
  A Fetch request body is one-shot, so verification and parsing cannot independently consume it.
- Define how each webhook secret is resolved: application-level signing secrets are Worker secrets;
  connection-specific secrets are encrypted credentials and must be resolved only after safely
  identifying the connection. Secrets never enter URLs, logs, queue messages, or delivery records.
- Add a single configured canonical public app origin for OAuth callbacks, Checkout success/cancel
  URLs, and Billing Portal return URLs. Do not derive a provider-facing URL directly from an inbound
  request origin in production.
- Keep return destinations app-relative and state-bound. On an OAuth denial, consume the state and
  return to its recorded safe path rather than leaving it usable until expiry.
- Require the signed-in callback user to match the user stored with the OAuth state before exchanging
  the authorization code.

## Billing-specific follow-up

Stripe Checkout return URLs are presentation only; they do not grant access. One-off payment grants
must wait for a paid Checkout Session. In particular, delayed payment methods need
`checkout.session.async_payment_succeeded`; `checkout.session.completed` alone can represent a
payment still in progress. A failed delayed payment should not grant an entitlement.

## Proof required when implemented

- Unit tests for raw-body verification, duplicate delivery acknowledgement, permanent versus
  transient failure statuses, and no credentials in queued messages.
- Provider contract tests for every `webhooks: true` provider.
- OAuth tests for callback-user mismatch, denial-state consumption, and unsafe return paths.
- Stripe mapper tests for paid immediate Checkout, delayed-payment success, and delayed-payment
  failure.

## Contract anchors

- Provider contract: `src/lib/modules/integrations/ports/integration-provider.ts`
- OAuth state: `src/lib/modules/integrations/ports/oauth-state-store.ts`
- OAuth lifecycle: `src/lib/modules/integrations/application/start-authorization.ts` and
  `complete-authorization.ts`
- Billing event mapping: `src/lib/modules/billing/adapters/stripe/mapper.ts`
- Billing grants: `src/lib/modules/billing/application/apply-billing-event.ts`
