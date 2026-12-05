# Contributor instructions

Read `tech.md` before architectural changes. Work test-first and deliver the smallest complete vertical slice.

## Do not re-invent the wheel

Before writing any shared component, helper, or primitive, check whether something already installed
does the job. In order:

1. **This repo** — `src/lib/components/ui/**`, `src/lib/shared/**`, `src/lib/platform/**`.
2. **shadcn-svelte** — `bunx --bun shadcn-svelte add <name>` installs it as owned code. The registry
   lists every component: <https://shadcn-svelte.com/registry/index.json>. It ships `spinner`,
   `skeleton`, `dialog`, `sonner`, and many more. Check before hand-rolling a UI element.
3. **The framework** — SvelteKit and Svelte already answer most of what a helper would.

Then keep it small:

- Build for the call sites that exist today. Count them first; one caller is not an abstraction.
- Ship the smallest thing that satisfies the request, then stop. Add enforcement (an
  `architecture:check` rule, a test) when the request is for a standard — not otherwise.
- If the work grows past roughly one primitive plus its call sites, say so before continuing.

## Product context

Read `docs/project/purpose.md` before product work. For a feature or behaviour change, read and keep
current the owning context under `docs/project/behaviour/<context>/`; use the same product language in
the domain types, ports, and tests. For user-facing work also read
`docs/project/design-system/README.md`. The `project-identity` skill establishes the pre-execution
identity that constrains this spine; styling, modelling, and slice-definition work follow it.

## Rendering: progressive enhancement, never a full reload

The app is server-rendered once and hydrated in the browser. After that first render the document
stays alive: **never force a full-page refresh.** No `location.reload()`, no `location.href = …` or
`location.assign/replace` for navigation, no `data-sveltekit-reload`, no `<meta http-equiv="refresh">`,
and no form left without `use:enhance` (an unenhanced submit is a full document POST). Navigate with
`goto()`, refresh data with `invalidate('app:thing')` or `invalidateAll()`, and let a server action's
`redirect(303, …)` be followed by `enhance`. The hydrated path must never throw the document away.
`architecture:check` fails on the banned calls. See `docs/architecture/README.md#rendering-ssr--client-hydration`.

**The no-JS guarantee is scoped to public routes.** The landing page, `/login`, and
`/invitations/[id]` stay fully awaited and fully server-rendered: the app must be reachable,
sign-innable, and usable without JavaScript. Routes under `/app` may stream — they are behind a
login the user completed with JavaScript.

## Sections own their data

Inside `/app`, a page is sections, not one blocking unit. Each section fetches its own data,
returns it as an unawaited promise from the page's server load, and renders its own skeleton
behind `{#await}`. The shell paints immediately; a section that resolves in 30ms never waits
behind one that takes 400ms. Data shared across the app — user, active organisation, entitlements,
navigation — is resolved once in the root layout and read from context, never refetched per
section.

**Authorisation costs nothing.** Identity and role are resolved once per request in
`hooks.server.ts` from the cookie cache, and every permission decision after that is
`roleHasPermission(role, permissions)` — synchronous and in-memory. A section never re-establishes
who the caller is; if it does, that cost multiplies by section count. See
[ADR 0003](docs/architecture/decisions/0003-sections-own-their-data.md).

## Architecture

Read `docs/architecture/adding-a-feature.md` first: it walks the `billing` module, which is the
reference implementation of every rule here. Copy its shape. Read `docs/architecture/README.md` for the
rules themselves and `docs/architecture/integrations-at-scale.md` before adding an external provider.

Modules are bounded contexts with `domain`, `application`, `ports`, `adapters`, and `ui` layers. Domain,
application, and ports code must never import a vendor SDK — wrap it in an adapter behind a port. Routes
import only module `client.ts`/`server.ts` entry points. Never add a generic `services`, `helpers`, or
vendor-specific route hierarchy, and never create a vendor-named module (Stripe is an adapter of
`billing`, not a `stripe` module). Run `bun run architecture:check` before handing off work; it fails CI
on each of these.

Create providers with `bun run integration:new <provider-id>`; do not hand-roll provider layouts or
edit generated registries.

## Code discovery

Prefer the codebase-memory MCP knowledge graph in this order:

1. `search_graph`
2. `trace_path`
3. `get_code_snippet`
4. `query_graph`
5. `get_architecture`

Fall back to `rg` for string literals, configuration, non-code files, or insufficient graph results.

## On-demand skills

The skill catalog is `.agents/SKILLS.md`. Skill names and descriptions are always available for
discovery; load a relevant `SKILL.md` only when it is invoked, and load a `references/` file only
when that body points to it.
