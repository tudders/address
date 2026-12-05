---
name: better-auth
description: Implement, debug, or review Better Auth in this Cloudflare SvelteKit repository. Use for email OTP, OAuth, sessions, cookies, Turnstile, KV secondary storage, D1 schema changes, auth routes, and protected layouts.
---

# Better Auth

Keep the deployed auth instance request-scoped because D1 and KV arrive through `event.platform.env`.

1. Treat `src/lib/server/auth/index.ts` as runtime configuration and root `auth.ts` as CLI-only configuration.
2. Mount `/api/auth/*` through the explicit SvelteKit route and attach the instance to `event.locals` in `hooks.server.ts`.
3. Keep OTP verification records in D1, session acceleration in KV, atomic rate limiting in a Durable Object, and OTP values hashed at rest.
4. Protect OTP sending with Turnstile in production and pass the token through `x-captcha-response`.
5. Deliver email through the native Cloudflare Email Service `EMAIL` binding; do not add a Node-oriented email SDK to the Worker bundle.
6. After changing plugins or models, regenerate the auth schema, review it, re-export it through `src/lib/server/db/schema.ts`, and generate a migration.
7. Test unauthenticated redirects, OTP sign-in, session hydration, sign-out, expired/invalid codes, and rate limits.

Never enable email/password hashing for this free-tier Worker template.
