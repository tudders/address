// Vendor-neutral capabilities. A capability names a behaviour ("generate text", "read invoices")
// independent of which provider supplies it, so product code can depend on `ai.generate` and accept a
// connection backed by OpenRouter today and another model host tomorrow. Providers declare the
// capabilities they implement; products bind to capabilities, not providers.
//
// Every capability here describes reading or writing a *tenant's* data in an account the tenant owns.
// None of them describe the app's own vendor accounts: the operator's Stripe account is the `billing`
// module's payment processor, reached through `BillingGateway`, and never appears as a capability.
// `finance.read` is deliberately not called `billing.read` -- it means "read this tenant's invoices
// out of their Stripe or Xero", which is the opposite direction from the `billing` module.

export const INTEGRATION_CAPABILITIES = [
	'ai.generate',
	'finance.read',
	'photos.read',
	'issues.read',
	'data.read',
	'data.write'
] as const;

export type IntegrationCapabilityId = (typeof INTEGRATION_CAPABILITIES)[number];

export function isIntegrationCapability(value: string): value is IntegrationCapabilityId {
	return (INTEGRATION_CAPABILITIES as readonly string[]).includes(value);
}
