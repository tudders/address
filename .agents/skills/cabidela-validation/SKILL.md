---
name: cabidela-validation
description: Validate data entering the backend in this repository. Use when a route accepts a form, JSON body, or query payload, or when changing schemas, validation error messages, or `src/lib/shared/validation.ts`.
---

# Request validation with Cabidela

Every user-supplied structured payload is validated at the route boundary with a JSON Schema before
it reaches a use case. Cabidela (`@cloudflare/cabidela`) is Cloudflare's Workers-safe validator: it
never uses `eval`, which Workers forbid, so do not swap in ajv's compiled mode.

1. Import `createValidator` and `formDataToObject` from `$lib/shared/validation`; never import
   `@cloudflare/cabidela` outside that file. The wrapper converts Cabidela's thrown errors into
   `{ ok: false, message }` so routes return `fail(400, { message })` without try/catch.
2. Define the schema in the route file. Validation of an HTTP payload is protocol translation, which
   is the route's job; domain invariants stay in the module's `domain/`.
3. Derive schema enums from domain values exported by a module's `client.ts` (for example
   `Object.keys(plans)` from billing), so extending a catalog needs no route edit.
4. Set `errorMessage` on the schema level whose failure the user should see; the wrapper enables
   `errorMessages: true`. Without one, Cabidela's positional message (paths like `/planId`) is
   returned instead.
5. Cabidela evaluates each `anyOf`/`oneOf` branch as a complete schema. A bare `{ required: [...] }`
   branch beside sibling `properties` rejects everything — spell out each branch's full shape.
6. Do not schema-validate signature-verified webhook bodies. The signature over the raw bytes is the
   validation, and the body must never be re-parsed before verification.
7. Reference implementation: the `checkout` action in `src/routes/app/billing/+page.server.ts`;
   wrapper behavior is specified in `src/lib/shared/validation.test.ts`. Extend those tests first
   when changing the wrapper.

Never import Cabidela or any validator SDK into a module's `domain/`, `application/`, or `ports/`
layers; `bun run architecture:check` fails the build on it.
