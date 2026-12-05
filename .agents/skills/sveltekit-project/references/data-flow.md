# Data flow: loads, actions, invalidation

## Which file

| Need                                         | File                                    |
| -------------------------------------------- | --------------------------------------- |
| DB, bindings (`platform.env`), secrets, auth | `+page.server.ts` / `+layout.server.ts` |
| Shared privileged data for a subtree         | `+layout.server.ts`                     |
| Browser-side data shaping (rare here)        | `+page.ts` (receives server `data`)     |
| JSON API, webhook, non-HTML response         | `+server.ts`                            |
| Form submission                              | Action in `+page.server.ts`             |

This repo defaults to server loads: data comes from module `server.ts` use cases via D1/KV
bindings, so universal loads rarely apply. A `+page.ts` may only import browser-safe code —
never `$lib/server/**` or a module's `server.ts`.

In this repo the route file stays thin: read the request, call one use case from the module's
`server.ts`, translate the result to `fail`/`redirect`/data. Business logic in a route fails
`bun run architecture:check`.

## Load rules

- Auth state comes from `event.locals` (set in `hooks.server.ts`) — never re-fetch the session.
- Gate protected subtrees in `+layout.server.ts`: `if (!locals.user) redirect(303, '/login');`
- Use the provided `fetch` from the load event, not global fetch — it forwards cookies and
  dedupes during SSR.
- Loads run in parallel; don't `await` sequentially what could be `Promise.all`.
- Return only what the page renders: explicit columns, paginated lists.

## Serialization (devalue, not JSON)

Load and action return values are serialized with devalue. **Fine:** primitives, plain objects,
arrays, `Date`, `Map`, `Set`, `RegExp`, `BigInt`, `undefined`. **Break:** functions, class
instances/custom prototypes, symbols, streams. ORM rows from Drizzle are plain objects and pass
through as-is. If something non-POJO leaks, convert at the route boundary — do not weaken the
domain type to please the wire.

## Control flow: fail / redirect / error

| Situation                            | Call                      | Semantics                        |
| ------------------------------------ | ------------------------- | -------------------------------- |
| Validation failure in an action      | `return fail(400, { … })` | Stays on page, fills `form` prop |
| Success navigation after an action   | `redirect(303, target)`   | Throws internally                |
| Not found / forbidden / broken state | `error(404, 'message')`   | Renders nearest `+error.svelte`  |

SvelteKit 2 idiom (used throughout this repo): call `redirect()`/`error()` **bare, no `throw`**.
They work by throwing, so:

- Never call them inside a `try` whose `catch` would swallow them — place the call after the
  `try` block (see `src/routes/app/billing/+page.server.ts`).
- If a `catch` is unavoidable, rethrow with `isRedirect(e)` / `isHttpError(e)` from
  `@sveltejs/kit` before handling.
- Return `fail()`, never throw it. Include the submitted values (minus secrets) so the form
  repopulates.

## Form actions

- Actions live only in `+page.server.ts`. Multiple operations → named actions,
  `<form method="POST" action="?/checkout">`.
- **Always add `use:enhance`** — it is not optional polish. Without it the browser performs a real
  document POST and the hydrated app is thrown away on every submit. Keep the server action and the
  plain `<form>` markup so the no-JS path still works; `enhance` upgrades that same form rather than
  replacing it with `fetch`, and follows the action's `redirect(303, …)` client-side.
- **The one exception:** an action whose success path redirects to a **third-party host** (Stripe
  Checkout or portal, an OAuth authorize URL). `enhance` calls `applyAction`, which routes a redirect
  through `goto` — and `goto` throws on an external URL. Leave those forms native and mark them
  `data-external-handoff` so the intent is declared; `architecture:check` requires one or the other.
  Examples: `billing/ui/pricing-table.svelte`, `integrations/ui/provider-card.svelte`.
- Validate the payload with the shared Cabidela helpers before touching a use case
  (`cabidela-validation` skill).
- The page reads results from the `form` prop: `let { data, form } = $props();`.
- 303 is the redirect status after a successful POST.

## Invalidation — the only way to refresh data

This app is server-rendered once and progressively hydrated. **A full-page refresh is never the
answer.** `location.reload()` discards hydrated state, re-runs every layout load, re-pays the Worker
round trip, and flashes the shell; `location.href = …` does the same for navigation.
`architecture:check` fails on both, plus `location.assign/replace`, `data-sveltekit-reload`, and
`<meta http-equiv="refresh">`.

| Want                                | Do                                                 |
| ----------------------------------- | -------------------------------------------------- |
| Fresh data for one load             | `depends('app:thing')` + `invalidate('app:thing')` |
| Fresh data for the whole page       | `invalidateAll()`                                  |
| Go somewhere else                   | `goto(resolve('/path'))`                           |
| Both, after client-side auth change | `goto(target, { invalidateAll: true })`            |
| Fresh data after a form action      | nothing — `use:enhance` invalidates on success     |

- Tag a load with `depends('app:thing')`, then `invalidate('app:thing')` re-runs just it.
- `invalidateAll()` re-runs every load for the current page — the blunt instrument, but still far
  cheaper than a reload. `src/lib/modules/integrations/ui/operation-runner.svelte` is the example:
  a mutation lands, then `await invalidateAll()` re-runs the page load so the list reflects it.
- **After client-side auth state changes** (better-auth client sign-in/out), layout loads are
  stale because `goto()` alone does not re-run them. Use one call:
  `await goto('/app', { invalidateAll: true });`
  Server-side `redirect()` from an action does not have this problem (full navigation).
- Reading `data.user` must stay reactive — don't destructure layout data into consts.

## Not in this repo

Remote functions (`*.remote.ts`, `query`/`command`/`form` from `$app/server`) require an
experimental flag that is not set in `vite.config.ts`. Do not introduce them; use the patterns
above.
