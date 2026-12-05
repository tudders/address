---
name: sveltekit-project
description: Implement or review Svelte 5 and SvelteKit features in this repository. Use for routes, layouts, server load functions, form actions, snippets, runes, invalidation, error boundaries, SSR boundaries, and vertical slices under src/.
---

# SvelteKit project

Build one end-to-end slice before adding horizontal abstractions. Routes are protocol adapters:
they import a module's `client.ts`/`server.ts` and translate request → use case → response,
nothing more (see `docs/architecture/adding-a-feature.md`).

## Workflow

1. Read `tech.md`, `src/lib/config/product.ts`, and the nearest route files.
2. Write the failing test first, implement the smallest correct change, then run `bun run check`,
   relevant Vitest tests, and the browser journey.
3. Run `bun run architecture:check` before handing off.

## Non-negotiable rules

1. Svelte 5 runes only — runes mode is forced in `vite.config.ts` (SvelteKit config lives there;
   there is no `svelte.config.js`). Never emit Svelte 4 syntax: no `export let`, `$:`, `on:click`,
   `<slot>`, or stores where runes fit. Use `onclick`, `$props()`, snippets, `{@render children()}`.
2. Import `page` and friends from `$app/state`, never `$app/stores`.
3. Keep server-only modules under `src/lib/server/**` and module `server.ts` entries; never import
   them into browser code. Bindings, secrets, and privileged data force `+page.server.ts` or
   `+layout.server.ts`.
4. Load authenticated state from `event.locals` (populated in `hooks.server.ts`), not a second
   client request.
5. Call `error(...)` and `redirect(...)` bare — SvelteKit 2 style, no `throw`, and never inside a
   `try` block that would swallow them (see `src/routes/app/billing/+page.server.ts`). Return
   `fail(status, data)` for validation errors.
6. `$effect` is the last resort: prefer an event handler, then `$derived`, then `{@attach}`, then
   `$effect`. Never use `$effect` to compute state from other state.
7. Validate every incoming payload with the shared Cabidela helpers (`cabidela-validation` skill);
   do not add an alternate validation library.
8. Remote functions (`*.remote.ts`, `$app/server` `query`/`command`/`form`) are NOT enabled in this
   repo. Use load functions, form actions, and `+server.ts` endpoints.
9. **Never force a full-page refresh.** The app is server-rendered once and progressively hydrated;
   after that the document stays alive. No `location.reload()`, no `location.href = …` /
   `location.assign` / `location.replace`, no `data-sveltekit-reload`, no `<meta http-equiv="refresh">`,
   and no `<form method="POST">` without `use:enhance` (an unenhanced submit is a document POST).
   Navigate with `goto()`, refresh server data with `invalidate('app:thing')` or `invalidateAll()`,
   and let `enhance` follow an action's `redirect(303, …)`. Keep the server action and plain form
   markup so the no-JS path still works — that is the enhancement being preserved, not bypassed.
   The sole unenhanced form is one whose action redirects to a **third-party host** (Stripe Checkout,
   an OAuth authorize URL): `enhance` would send that redirect through `goto`, which refuses external
   URLs, so the form stays native and declares `data-external-handoff`.
   `architecture:check` fails on the banned calls.
10. Project explicit database columns and paginate list queries.

## Decision quick reference

| Need                                       | Use                                         |
| ------------------------------------------ | ------------------------------------------- |
| DB, bindings, secrets, privileged data     | `+page.server.ts` / `+layout.server.ts`     |
| Data massaging that may run in the browser | `+page.ts` (rare here; prefer server load)  |
| Webhooks, JSON APIs, non-HTML responses    | `+server.ts`                                |
| Form submission                            | Form action + `use:enhance`                 |
| Mutable reactive value                     | `$state()`                                  |
| Computed value                             | `const x = $derived(...)`                   |
| DOM/third-party element wiring             | `{@attach ...}`                             |
| External side effect only                  | `$effect()` with cleanup                    |
| Go to another page                         | `goto(resolve('/path'))` — never `location` |
| Show fresh server data after a mutation    | `invalidate('app:thing')` — never a reload  |

## References (load only what the task needs)

- `references/runes-and-components.md` — rune selection, reactivity gotchas, props/bindable,
  snippets, component APIs.
- `references/data-flow.md` — load functions, serialization, form actions, invalidation,
  client-auth refresh.
- `references/routing-errors-ssr.md` — route files, layouts/groups, error boundaries,
  `svelte:boundary`, SSR/hydration boundaries.

UI components and styling belong to the `shadcn-tailwind` skill; auth flows to `better-auth`;
bindings and deploys to `cloudflare-workers`.
