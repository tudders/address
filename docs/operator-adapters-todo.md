# Operator adapter TODO

Add consistent, replaceable seams for services operated by the application. These are
**operator-owned adapters**, not tenant-configured providers in the `integrations` module. Select
them at deployment/composition time and keep vendor SDKs, DTOs, credentials, and error types inside
the owning module's `adapters/` layer.

Do not introduce a generic provider registry or `services/` directory. Each capability owns a narrow
port expressed in its own language.

## Billing

- [ ] Refine `BillingGateway` so it describes billing capabilities rather than Stripe Checkout
      concepts, including providers without an equivalent hosted customer portal.
- [ ] Model payment, mandate/payment-method, subscription, refund, and asynchronous settlement states
      in product language; map each provider's lifecycle in its adapter.
- [ ] Add a provider id to stored customer, subscription, and payment references so two providers can
      coexist during a migration. Define the migration path for existing Stripe records.
- [ ] Add a reusable billing-gateway contract suite covering idempotent customer creation, checkout or
      authorization flows, verified webhook mapping, payment confirmation, refunds, and supported
      management operations.
- [ ] Keep Stripe under `billing/adapters/stripe/`; add future providers such as GoCardless beside it,
      behind the same product-facing ports.
- [ ] Move adapter selection and provider-specific environment parsing into one composition point.
- [ ] Remove provider names and instant-payment assumptions from billing UI and route messages.

## Email

- [ ] Keep `OtpEmailSender` as the auth-owned port and the Cloudflare Email Service implementation as
      one adapter.
- [ ] Add a second email adapter to prove the seam, selected through deploy-time configuration such as
      `MAIL_PROVIDER`.
- [ ] Add a shared sender contract suite covering message mapping, provider failure normalization,
      incomplete production configuration, and secret-safe errors.
- [ ] Decide and document retry behavior. Use a queue only when delivery may safely outlive the
      request; authentication OTP failures should remain visible to the caller.
- [ ] Create a broader notifications capability only when a second product context needs transactional
      email. Do not broaden the auth OTP port speculatively.

## Observability

- [ ] Define a small vendor-neutral telemetry port for structured logs, errors, metrics, and trace or
      correlation context.
- [ ] Keep console/Cloudflare as the local/default adapter and add external backends under an
      observability capability's `adapters/` layer.
- [ ] Replace direct `console.error` calls in routes and modules with structured, stable event names.
- [ ] Establish redaction rules before exporting telemetry: no credentials, OTPs, raw integration
      payloads, webhook bodies, or unnecessary personal data.
- [ ] Specify failure behavior, sampling, correlation ids, and whether telemetry delivery is
      best-effort or buffered.
- [ ] Add adapter contract tests that verify field mapping, redaction, and that telemetry failures do
      not break product requests.

## Complete when

- [ ] Each capability can replace its provider by adding an adapter and changing composition, without
      changing domain or application use cases.
- [ ] Provider-specific environment variables and setup instructions are documented alongside the
      adapter and represented in the example environment/types.
- [ ] Relevant unit and contract tests pass.
- [ ] `bun run architecture:check`, `bun run check`, and `bun run lint` pass.
