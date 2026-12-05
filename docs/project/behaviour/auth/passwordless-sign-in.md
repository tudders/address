---
fact: auth/passwordless-sign-in
owner: auth
---

# Passwordless sign-in

## Fact

A visitor can authenticate with an email one-time code. Protected application routes admit only an
authenticated session, and signing out removes that access.

## Examples

- Given a visitor requests a code and supplies the accepted code, when verification succeeds, they
  enter the authenticated workspace.
- Given an unauthenticated visitor requests `/app`, they are redirected to sign-in.
- Given email delivery fails, the visitor remains on the email step and is explicitly told that no
  code was sent.
- Given an authenticated user signs out, a later request to `/app` is redirected to sign-in.

## Contract anchors

- Public boundary: `src/lib/modules/auth/client.ts` and `server.ts`
- Delivery port: `src/lib/modules/auth/ports/otp-email-sender.ts`
- Browser proof: `tests/e2e/starter.e2e.ts`
- Focused error proof: `src/lib/modules/auth/ui/login-errors.test.ts`
