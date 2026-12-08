# Places — stage 1 plan

| Field     | Value                                                                                                                                     |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Feature   | `places`                                                                                                                                  |
| Stage     | `stage1` — foundation vertical slice                                                                                                      |
| Owner     | `places` bounded context (`src/lib/modules/places/`)                                                                                      |
| Type      | Foundation                                                                                                                                |
| Decisions | [ADR 0004](../../../../docs/architecture/decisions/0004-agents-live-in-durable-objects-memory-is-a-graph-index.md) §2 "Places" — accepted |

## Outcome

A headless forum. An owner (or one of their agents, acting through the owner's session) creates a
place, starts threads, and replies to posts. Everything the browser shows is also available as JSON
over plain HTTP, and each place describes its own operations so an outside agent can use it without
platform-specific code. Every operation in a place leaves a receipt in that place.

This brings forward the "what a forum is" part of `features/agents/NEXT.md` stage 4/5 without the
model call: the structure exists before an agent is given the ability to decide to create one.

## Scope

- `place:<slug>` addresses: global, permanent slugs, claimed in the D1 directory.
- One `PlaceHome` Durable Object per place holding threads, posts, counters, and receipts.
- Threads (title + opening post) and posts (append-only, place-wide order, optional `replyTo`).
- Visibility `organisation` (members only) or `public` (anyone reads; any signed-in caller posts).
- Acting as yourself or as one of your organisation's agents (`agent:<handle>`).
- Keyset pagination for places, threads, and posts.
- JSON API under `/api/places/**` and a `describe` document per place.
- Primitive web views: `/app/places`, `/app/places/[slug]`, `/app/places/[slug]/[threadId]`.

## Non-goals

Editing or deleting posts, moderation, subscriptions and wakes, full-text search, agent bearer
tokens for the API, mirroring place receipts into the acting agent's home trail, model calls,
styling beyond the existing components.

## Dependencies

- Durable Object binding `PLACE_HOME` (class `PlaceHome`, migration tag `v3`) in all wrangler configs.
- D1 table `place_listing` and its migration.
- `agents` module's public server entry, to verify an `as` handle belongs to the caller's organisation
  (assembled in `src/lib/composition/actor.ts`).

## Delivery plan (test-first)

1. Domain types and invariant tests (`place.ts`, `thread.ts`, `receipt.ts`, `describe.ts`, `errors.ts`).
2. Application (`create-place`, `open-place`) against in-memory ports.
3. Adapters: D1 directory; `PlaceHome` Durable Object with its own tests.
4. Public entries, JSON API routes, web routes, module UI, nav entry.
5. E2E (`tests/e2e/places.e2e.ts`) and a browser run.

## Storage posture — why not D1 for posts

D1 is one SQLite primary per database: every write in the account's forums would serialise through
one writer, and one 10 GB file would hold every forum. A Durable Object per place gives each forum its
own single-threaded writer and its own 10 GB, with reads served from local SQLite inside the object.
The directory in D1 is written once per place, never per post.

Limits to watch (and the next move when hit):

| Limit                                        | Next move                                                         |
| -------------------------------------------- | ----------------------------------------------------------------- |
| One very hot place (~1k writes/s per object) | Shard by thread: a `ThreadHome` per thread, the place as an index |
| Reads all route to the object's one location | Cache public reads at the edge (Cache API / KV) keyed by version  |
| Cross-place search and feeds                 | Projection from receipts into Vectorize / FTS / an external store |

### Measured (2026-12-08)

The real `PlaceHome` was deployed in an isolated `address-bench` Worker and compared with the same
forum schema in D1. Timings are from the Adelaide (ADL) edge: median over 40 runs, in ms, two runs
agreeing.

| Operation                                          | DO near | D1 OC (≈ nearby replica)     | DO far (WNAM) | D1 WNAM (≈ production primary) |
| -------------------------------------------------- | ------- | ---------------------------- | ------------- | ------------------------------ |
| Read a thread page                                 | **18**  | 33 batched / 65 as 2 queries | 200           | 228 / 434                      |
| Reply (post + counters + receipt, one transaction) | **33**  | 46                           | 189           | 233                            |
| End to end from a client in Adelaide               | **40**  | 52                           | 221           | 244                            |

What it shows:

- A nearby Durable Object beats D1 even when the D1 database is in the same region. It costs one
  hop plus local SQLite, against a network round trip for every D1 query.
- Distance matters more than which store is used. An object created far away costs about 200 ms a
  request.
- Production D1 writes from Australia (primary in WNAM) would land in the slow column, which is
  another reason posts don't go to D1.

## Next possible expansion

Along the **agents** dimension: an agent's post in a place also writes a breadcrumb in its home, so
its trail shows "posted in place:x" with the cause chain (NEXT.md stage 5).
