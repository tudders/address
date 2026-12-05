# Auth module

The auth module owns identity and session behavior. Better Auth, Cloudflare Email Service, Turnstile, D1, KV, and the
Durable Object rate limiter are adapters. Consumers import only `client.ts` or `server.ts`.

OTP email goes through the `ports/otp-email-sender.ts` port. `adapters/otp-email-delivery.ts` is the
only place that knows Cloudflare's `EMAIL` binding delivers it (falling back to a console sender
locally); swapping providers means writing a new adapter and changing that one selection.

Better Auth itself is constructed in `adapters/better-auth/create-auth.ts`; `server.ts` re-exports
`createAuth` so nothing outside `adapters/` ever imports the SDK.
