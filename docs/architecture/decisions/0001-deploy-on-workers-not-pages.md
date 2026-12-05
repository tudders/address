# ADR 0001: Deploy on Cloudflare Workers, not Pages

Date: 2026-07-12
Status: Accepted

## Context

Cloudflare offers two ways to host a SvelteKit app: Pages (git-connected builds, historically the
easier path) and Workers (a single deployed script with a static-assets binding). The question of
"Pages for simplicity, Workers later when we need Durable Objects" recurs, so the decision is
recorded here.

The deciding fact: this app already depends on a Durable Object. `AuthRateLimiter`
(`src/lib/modules/auth/adapters/cloudflare/auth-rate-limiter.do.ts`) sits in the critical path of
auth, is bound in `wrangler.jsonc`, and is exported from the application Worker entry (`worker.js`).

## Decision

Deploy the application as a Cloudflare Worker via `wrangler deploy` (`bun run deploy`). Static
assets are served through the Workers Static Assets binding (`ASSETS`), which is the Pages hosting
model absorbed into Workers.

## Rationale

- **Pages cannot export Durable Object classes.** A Pages Functions bundle may only bind to a DO
  deployed in a separate Worker (`script_name`). Moving to Pages would split the app into two deploy
  units on day one. The standalone `workers/auth-rate-limiter` Worker exists only because Wrangler's
  local platform proxy requires an external `script_name` in dev; production keeps the DO inside the
  one application Worker.
- **The deployment-ergonomics gap is gone.** Workers Builds provides git-push-to-deploy, and
  `wrangler.jsonc` already enables `preview_urls` and `workers_dev` for per-version preview URLs.
- **Pages is in maintenance mode.** Cloudflare's guidance for new projects is Workers; new platform
  features (static assets, observability, gradual deployments, cron triggers, queue consumers) ship
  to Workers only.
- **The toolchain is already Workers-native.** `adapter-cloudflare` builds against
  `wrangler.adapter.jsonc`; dev and preview run through `wrangler dev` with the real bindings.

## Consequences

- One deploy unit: app, assets, and the DO ship together; no cross-worker binding drift in
  production.
- Push-to-deploy requires connecting the repo to Workers Builds in the Cloudflare dashboard (or
  keeping CI on `bun run deploy`).
- Revisit only if the DO is retired _and_ Pages regains feature parity — as of this writing the
  trend is the opposite.
