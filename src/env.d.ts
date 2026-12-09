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

	// Agents. The domain agents receive mail at: `<issued local part>@<AGENT_EMAIL_DOMAIN>`, routed to the
	// Worker's `email` handler by a Cloudflare Email Routing catch-all. Empty switches email off, and
	// mail is rejected at SMTP time.
	AGENT_EMAIL_DOMAIN?: string;
	// Never configure this. worker.js makes one up for each inbound email and passes it, in that call's
	// own env, to the internal `/hooks/mail` route, which refuses any request without it.
	AGENT_MAIL_TOKEN?: string;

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

	// Thinking: Cloudflare AI Gateway in front of OpenRouter (docs/howto/cloudflare.md, "AI Gateway").
	// Model calls go through the gateway only when all three are set; otherwise straight to
	// OpenRouter, as in local runs. `AI_GATEWAY_ID` and `CF_ACCOUNT_ID` are plain vars in
	// wrangler.jsonc; `AI_GATEWAY_TOKEN` is the gateway's auth token, a secret
	// (`wrangler secret put AI_GATEWAY_TOKEN`). `AI_GATEWAY_BASE_URL` overrides the gateway's
	// OpenRouter endpoint, e.g. `…/openrouter/v1`; it defaults to
	// `https://gateway.ai.cloudflare.com/v1/<CF_ACCOUNT_ID>/<AI_GATEWAY_ID>/openrouter`.
	AI_GATEWAY_ID?: string;
	CF_ACCOUNT_ID?: string;
	AI_GATEWAY_TOKEN?: string;
	AI_GATEWAY_BASE_URL?: string;
	// The Workers AI text classifier that screens untrusted content for prompt injection, layered over
	// the built-in patterns. Unset: patterns only. See thinking/adapters/workers-ai/prompt-screen.ts.
	PROMPT_SCREEN_MODEL?: string;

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
