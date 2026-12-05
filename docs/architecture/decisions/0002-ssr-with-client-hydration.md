# ADR 0002: Render with SSR + client hydration

Date: 2026-07-12
Status: Accepted

## Context

SvelteKit supports three rendering modes per route: server-side rendering with client hydration
(the default), prerendering at build time, and client-only rendering (`ssr = false`). The choice
recurs — "prerender the landing page", "make the dashboard an SPA" — so the strategy is recorded
here.

Two facts about this app decide it:

- `hooks.server.ts` resolves a session on every request, and even the landing page branches on it
  ("Sign in" vs "Open app"). A prerendered page cannot see the session.
- All data access goes through `event.platform.env` bindings (D1, KV) inside server load
  functions. A prerendered route may not touch `platform.env` — with `prerender = true` the root
  page 500s as soon as a `.dev.vars` exists (see the comment in `src/routes/+page.ts`).

## Decision

Every route is server-side rendered on the Worker and hydrated in the browser. This is the
SvelteKit default; the architecture treats it as the settled mode, not an accident.

- Do not set `export const prerender = true` on session-aware or binding-dependent routes — which
  today is every route. `src/routes/+page.ts` sets `prerender = false` explicitly to document
  this.
- Do not set `export const ssr = false`. Client-only rendering is a last resort for a page whose
  content genuinely cannot render on a server (heavy canvas/WebGL), and it needs an ADR-level
  reason.
- Data loading happens in server load functions; the client receives serialized data and
  hydrates. Interactivity is Svelte 5 runes on top of server-rendered markup.
- **The server render happens once per visit.** After hydration, nothing may force the document to
  reload: no `location.reload()`, no `location.href`/`assign`/`replace` navigation, no
  `data-sveltekit-reload`, no `<meta http-equiv="refresh">`, and no form without `use:enhance`.
  Navigation is `goto()`; refreshing server data is `invalidate()`/`invalidateAll()`.
  `bun run architecture:check` fails on the banned calls.

## Rationale

- **Personalization is first-paint, not a flicker.** Session-aware markup is rendered on the
  Worker from `event.locals`; the browser never paints a logged-out shell for a logged-in user.
- **The Worker is already in the request path.** Unlike a static host where SSR costs extra
  infrastructure, every request here runs the Worker anyway — SSR is the cheap default and edge
  latency makes it fast.
- **One data path.** Server loads read bindings directly; there is no second client-side fetch
  layer, no API duplication for the pages' own data, and no loading-spinner-first UX.
- **Progressive enhancement stays real.** Server-rendered forms with actions work before and
  without JavaScript; hydration upgrades them via `use:enhance`. The upgrade is worthless if the
  hydrated app then throws the document away — a reload costs a Worker round trip, every layout
  load, and the shell flash that SSR was chosen to prevent.

## Consequences

- Every component must be SSR-safe: no `window`, `document`, or `localStorage` at module scope or
  during render. Browser-only work goes in `onMount`, `$effect` (neither runs on the server), or
  behind `browser` from `$app/environment`.
- Server render and first client render must produce identical markup. Random values,
  timezone-dependent formatting, or browser-conditional branches during render cause hydration
  mismatches; compute such values in a load function or after mount.
- Module scope on the server is shared across requests — per-request state lives in
  `event.locals`, never in module-level singletons.
- Playwright journeys assert against server-rendered HTML plus hydrated behavior; a page that
  only works after client-side fetching is a regression, and so is one that reaches its next state
  by reloading the document.
- A reload is usually a symptom, not a fix: it means state changed somewhere the router cannot see.
  Tag the load with `depends('app:thing')` and invalidate it instead of reaching for the reload.
- Revisit prerendering only for a future page that provably depends on neither session nor
  bindings (e.g. a static legal page) — and record the exception where it is made.
