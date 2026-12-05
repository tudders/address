# Routing, error boundaries, SSR

## Route files

| File                | Role                                             |
| ------------------- | ------------------------------------------------ |
| `+page.svelte`      | Page component (`let { data, form } = $props()`) |
| `+page.server.ts`   | Server load + form actions                       |
| `+page.ts`          | Universal load (rare here)                       |
| `+layout.svelte`    | Wraps descendants; `{@render children()}`        |
| `+layout.server.ts` | Shared server data / auth gate for a subtree     |
| `+error.svelte`     | Error boundary for routes **below** it           |
| `+server.ts`        | Endpoint (GET/POST/… handlers)                   |

- Dynamic segments: `[id]`; catch-all `[...rest]`; optional `[[lang]]`.
- Route groups `(group)/` organize layouts without affecting URLs — use them to separate
  authenticated shells from public pages instead of duplicating layout logic.
- Page UI that belongs to a module lives in `src/lib/modules/<m>/ui/` and is imported through the
  module's `client.ts`; route folders hold only `+` files.

## Error handling

- `+error.svelte` catches errors from load functions and rendering in routes **below** it; an
  error in a layout's own load is caught by the boundary **above** that layout. Keep a root
  `src/routes/+error.svelte` as the final fallback.
- Read status/message via `page` from `$app/state`: `page.status`, `page.error?.message`.
- Expected failures → `error(404 | 401 | 403, 'message')` in the load, not conditional rendering
  of missing data in the component. Unexpected exceptions bubble to a generic 500.
- `handleError` in `hooks.server.ts` is the single place for logging/reporting unexpected errors
  and shaping the public message — never leak internals to the client.
- Branch the error page on `page.status` (404 vs 403 vs 5xx) rather than adding per-route error
  pages you don't need.

## svelte:boundary (component-level)

| Aspect   | `<svelte:boundary>`           | `+error.svelte`    |
| -------- | ----------------------------- | ------------------ |
| Scope    | Component subtree             | Route segment      |
| Recovery | `reset()` in `failed` snippet | Navigate away      |
| Catches  | Render + `$effect` errors     | Load/render errors |

```svelte
<svelte:boundary onerror={(e) => console.error(e)}>
	<RiskyWidget />
	{#snippet failed(error, reset)}
		<p>Widget failed.</p>
		<button onclick={reset}>Retry</button>
	{/snippet}
</svelte:boundary>
```

It does **not** catch event-handler or async/timeout errors — handle those where they happen.
Use it to keep one failing widget (chart, third-party embed) from taking down the page; route
failures stay with `+error.svelte`.

## SSR and hydration

SSR + client hydration is the settled rendering strategy for every route
(`docs/architecture/decisions/0002-ssr-with-client-hydration.md`); prerendering and `ssr = false`
are ADR-level exceptions, not per-page conveniences.

- Every component renders on the server first. `window`, `document`, `localStorage` in module
  scope or during render crash SSR.
- Browser-only work goes in `onMount`, `$effect` (neither runs on the server), or behind
  `browser` from `$app/environment`.
- Never read per-user state from module-level singletons on the server — module scope is shared
  across requests. Per-request state lives in `event.locals`.
- Keep server-rendered and first-client-render output identical; divergence (random values,
  timezone-dependent formatting, browser-conditional markup) causes hydration mismatches. Compute
  such values in a load or after mount.
- `export const ssr = false` is a last resort (heavy canvas/WebGL); never for "it's easier".
- `page`, `navigating` come from `$app/state` — `$app/stores` is the deprecated path and is not
  used in this repo.
