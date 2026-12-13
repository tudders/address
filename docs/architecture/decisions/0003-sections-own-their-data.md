# ADR 0003: Sections own their data, and authorisation costs nothing

Date: 2026-08-08
Status: Accepted

## Context

A page like People is not one thing. It is several sections — organisation details, members,
invitations, and eventually groups — that happen to share a heading. It now lives at
`/app/settings/organisation`. Today they are
loaded as one blocking unit: `+page.server.ts` awaits everything, and the page paints when the
slowest part is done.

Two measurements force the question.

`docs/diag/fetch people.png` and `fetch trace 2.png`: a single section of one page cost 10 D1
queries, then 6 after removing a redundant permission call, each ~210ms and strictly sequential.
The per-query cost is network distance from the Worker to the D1 primary, not query time —
`count(*)` on a one-row table cost 212ms, the same as everything else.

The second is arithmetic rather than measurement. **If a section owns its data access and
authorisation costs a round trip, authorisation multiplies by section count.** Three sections that
each re-resolve session → member → user pay for identity three times to render one page. The
pattern that makes sections independent is the same pattern that makes a slow auth check
catastrophic.

## Decision

**A section owns its own data access.** It declares what it needs, fetches it independently of its
siblings, and renders its own pending state. Sections do not block each other, and a page is not a
single load-everything unit.

**Authorisation is resolved once per request and costs single-digit milliseconds.** It is not a
per-section round trip, not a per-call round trip, and not a database query. Concretely:

- The caller's identity and organisation role are resolved once, in `hooks.server.ts`, onto
  `event.locals`, from Better Auth's cookie cache — data that travels with the request rather than
  being fetched. The role must be carried in the session payload for this to hold.
- Every permission decision after that is `roleHasPermission(role, permissions)` — synchronous,
  in-memory, evaluated against the role definitions in `access-control.ts`. Zero network.
- A section's data query is then only its own data. It never re-establishes who the caller is.

**Data shared across the application is resolved once and shared, not refetched per section.** The
user, the active organisation, entitlements, and navigation are loaded in the root layout and read
from context or a store. A section fetching shared data for itself is the bug this clause exists to
prevent.

**Sections stream from the page's server load; they do not become a client-side fetch layer.** Each
section's data is returned as an unawaited promise and rendered behind `{#await}` with a skeleton.
One request per navigation, shell painted immediately, sections resolving independently and in
parallel.

## Rationale

- **Independent sections are only affordable if identity is free.** Three sections × a 210ms auth
  check is 630ms spent proving the same thing three times. Moving the role into the cookie cache is
  what buys the right to fan out at all — the two halves of this ADR are one decision.
- **Streaming beats client-side fan-out at this latency.** Three client-initiated fetches each pay
  the client→Worker round trip before their query even starts. Streaming pays that once and then
  overlaps the queries behind it. For a globally distributed audience that gap is not marginal.
- **It preserves the one data path.** Server loads read bindings directly. There is no second API
  surface to duplicate, secure, and keep in sync with the loads.
- **Skeletons are honest here.** ADR 0002 rejected "loading-spinner-first UX" when the alternative
  was a fast complete render. That is not the choice on offer: the alternative is a blank page for
  as long as the slowest section takes. A section that paints in 30ms should not wait behind one
  that takes 400ms.

## The audience is global, so the fix must be geography-proof

This app serves users worldwide. That rules out any strategy whose benefit depends on the user
being near a particular place, and it makes **Smart Placement the wrong primary lever**: placement
moves the Worker _away_ from users and next to the database, which optimises whichever region the
database lives in and taxes everyone else. It is worth having where the database round trips
dominate, but it is a mitigation, not the answer.

More sharply: **Smart Placement and D1 read replication are opposing strategies and should not both
be relied on.** Placement moves compute to the data. Replication moves the data to the compute. If
the Worker has been pulled to the primary's region, replicas sitting near users have nothing
running next to them. Choose one — and for a globally distributed, read-heavy app, replication is
the one that scales.

The strategy is therefore three layers, cheapest first:

1. **Costs no network at all** — identity and role from the cookie cache. Identical in Adelaide,
   London, and São Paulo, because nothing travels. This is the only layer that is truly
   geography-proof, which is why authorisation belongs in it.
2. **Reads served near the user** — D1 read replication through the Sessions API
   (`env.DB.withSession(...)`, available in the current runtime types). Reads go to a nearby
   replica; writes still go to the primary. Consistency is held by the session bookmark, which is
   what keeps read-your-writes honest after a mutation.
3. **Fewer round trips for whatever remains** — `D1Database.batch()` sends multiple statements in
   one round trip. A section should cost one round trip, not one per query it happens to need.

Under this model a section's cost is a single replica-local round trip, and authorisation adds
nothing to it, anywhere in the world.

## Relationship to ADR 0002

This narrows one clause of [ADR 0002](0002-ssr-with-client-hydration.md) and contradicts none of it.

ADR 0002 says "no loading-spinner-first UX" and "a page that only works after client-side fetching
is a regression." Both stand. Streamed sections are server-rendered from the page's own load, over
one request; nothing moves to a client fetch layer, and the shell is server-rendered as before.
What changes is that "the page renders when its data is ready" becomes "the page renders
immediately and each section resolves when its own data is ready."

### The no-JavaScript boundary

SvelteKit resolves streamed promises through inline scripts, so a streamed section does not render
without JavaScript. The guarantee is therefore **scoped rather than dropped**:

- **Public routes stay fully awaited and fully server-rendered** — the landing page, `/login`, and
  `/invitations/[id]`. These are where a visitor first meets the product, where JavaScript is least
  certain, and where the content is small enough that awaiting it costs nothing. Form actions
  continue to work without JavaScript, and `use:enhance` continues to upgrade them.
- **Routes under `/app` may stream their sections.** This is authenticated, returning-user
  territory, already gated behind a login the user completed with JavaScript.

The guarantee now reads: _the app is reachable, sign-innable, and usable without JavaScript_ — not
_every authenticated dashboard section renders without JavaScript_. That is the line, and it is
drawn at `/app`.

## Consequences

- The organisation role must be added to the session payload and populated at session creation.
  Until that lands, `callerRole()` is one round trip and this ADR's cost model does not hold.
- **A cached role goes stale.** A demoted admin keeps admin capability until the cache expires.
  Two mitigations are required, not optional: revoke the user's sessions on role change so the
  demotion is immediate, and re-verify authoritatively for privileged writes — Better Auth models
  this distinction already (`sessionMiddleware` versus `sensitiveSessionMiddleware`, which forces
  `disableCookieCache`). Cheap role for reads and rendering; authoritative role for mutations.
- Every section needs a designed skeleton, not a spinner in a box. Layout shift between skeleton
  and content is the failure mode.
- A section's error is its own: one failed section shows an error in place while its siblings
  render. `{#await}` catch blocks, not a whole-page 500.
- `architecture:check` should grow a rule for the shared-data clause — a section load re-fetching
  the user or organisation is mechanically detectable and worth failing on.
- Per-section refetch granularity is not free with load functions: `invalidate('app:invitations')`
  re-runs the whole load. If a section genuinely needs to refresh alone, that is the argument for
  SvelteKit remote functions (`query()` in `.remote.ts`), which are available on Kit 2.63 behind
  `experimental.remoteFunctions`. Revisit when a real case appears rather than adopting them ahead
  of one.

## Note (2026-12-13): sections that read one single-threaded object are read in one call

Added with agents stage 8. It narrows "each section fetches its own data" for one case and changes
nothing else.

The rule above assumes sections read from something that answers in parallel: three D1 queries
overlap, so a 30 ms section never waits behind a 400 ms one. A Durable Object does not answer in
parallel. It is single-threaded, so N calls to the same object from one page load queue behind each
other and behind the awaited call that already proved the caller may see the page. The agent page
made seven such calls to the agent's home (profile, messages, inbox, hooks, addresses, trail,
approvals); the sections "streamed", but each only waited its turn at the same door.

So: **when every section of a page reads the same single-threaded object, the page reads them in one
call** (`AgentHome.opening`), awaited once, where the ownership check already was. The load then
returns each section's slice as its own, already resolved, promise.

What stays as this ADR says:

- **A section still owns its data.** Each section component takes its own slice, renders behind its
  own `{#await}` with its own skeleton and its own error, and pages or refreshes on through its own
  API route. Nothing about a section component changed.
- **Authorisation still costs nothing.** The one call carries the caller's organisation and the home
  checks it; no section re-establishes who the caller is, and what a member may change is
  `roleHasPermission` in memory.
- **It is not a licence to batch.** Sections that read different stores, or a store that answers in
  parallel (D1, KV, another object), still fetch independently and stream. One call is right only
  because a second call to the same object could not have started sooner.
- **One answer for every member.** The single read holds nothing one role may see and another may
  not, so it is not a place where a permission check can be forgotten. Anything role-bound (a hook's
  secret) stays behind its own route.

What follows the first paint on that page is pushed on one WebSocket to the same object
(`GET /api/agents/<id>/live`), which is the page's only other call to it.
