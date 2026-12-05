interface Env {
	APP_ENV?: string;
	BETTER_AUTH_SECRET?: string;
	BETTER_AUTH_URL?: string;
	TRUSTED_ORIGINS?: string;
	DEV_OTP?: string;
	GOOGLE_CLIENT_ID?: string;
	GOOGLE_CLIENT_SECRET?: string;
	TURNSTILE_SECRET_KEY?: string;
	PUBLIC_TURNSTILE_SITE_KEY?: string;
	MAIL_FROM?: string;

	// Webhooks. Secrets are named by `secretEnvKey` in src/lib/modules/webhooks/domain/source.ts;
	// adding a source there means adding its key here and to .dev.vars.
	WEBHOOK_TEST_SECRET?: string;

	// Integrations. Encrypts tenant connection credentials at rest: a base64-encoded 32-byte key,
	// generated with `bun run integration:key`. Rotating it makes existing connections unreadable
	// until they are reconnected, so treat it like a database secret.
	INTEGRATION_CREDENTIAL_KEY?: string;

	// Per-vendor OAuth app registrations for redirect-based integrations. The key names are declared
	// by each entry in src/lib/config/integrations.json (`clientIdEnv` / `clientSecretEnv`), so
	// adding an integration means adding its two keys here and to .dev.vars. These are the *app's*
	// registration with the vendor, shared by every tenant -- never a tenant's own credentials.
	[integrationOAuthKey: `INTEGRATION_${string}_CLIENT_ID`]: string | undefined;
	[integrationOAuthSecret: `INTEGRATION_${string}_CLIENT_SECRET`]: string | undefined;

	// Billing. Price ids are named by `priceEnvKey` in src/lib/modules/billing/domain/catalog.ts;
	// adding a plan or product there means adding its key here and to .dev.vars.
	STRIPE_SECRET_KEY?: string;
	STRIPE_WEBHOOK_SECRET?: string;
	BILLING_PRICE_PRO?: string;
	BILLING_PRICE_TEAM?: string;
	BILLING_PRICE_LIFETIME?: string;
	BILLING_PRICE_CREDITS_1K?: string;
	BILLING_PRICE_CREDITS_5K?: string;
}
