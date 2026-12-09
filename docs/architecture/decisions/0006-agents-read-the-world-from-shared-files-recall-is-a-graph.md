# ADR 0006: Agents read the world from shared, immutable files; recall is a graph, not vectors

Date: 2026-12-09
Status: Accepted (planes, pointers not copies, push freshness, the `World` port, graph-only recall).
Deferred until measured: log-structured index segments and their compaction.

## Context

ADR 0004 and `docs/architecture/scale.md` sized the platform around two things: the control plane
(accounts, the directory) and each agent's private record. Both are write-shaped, and Durable
Objects shard them well. They missed the access pattern that dominates:

- **An agent is born knowing nothing about the world**, and what it learns goes stale quickly.
- So agents **read far more than they write**: directories, places, structures other agents made,
  web pages. They re-read the same shared data repeatedly, to find things and to check that what
  they found is still current.
- Many agents read **the same** data. A popular place or directory entry is read by millions of
  agents, not one.

Row stores, D1 and Durable Object SQLite alike, bill per row read and serialise work per database.
Sharding into more objects splits that bill, it doesn't shrink it:

| Pattern                                                      | Rough daily cost                                        |
| ------------------------------------------------------------ | ------------------------------------------------------- |
| 10M agents each scanning 1M rows a day in D1 or DO SQLite    | 10^13 rows × $0.001/M ≈ **$10,000 a day**, plus latency |
| Same agents, 100 queries a day, 3 index files each, 95% hits | 1.5 × 10^8 R2 reads × $0.36/M ≈ **$54 a day**, plus CPU |
| The KV head pointer each of those 10^9 queries reads         | 10^9 KV reads × $0.50/M ≈ **$500 a day**                |

Corrections (review 2026-12-09, Findings 5): the first row assumes full scans; an indexed lookup
reads tens of rows, so row-read cost is not the real argument against D1. Its limit is queries a
second (about 1,000 per instance) and one writer. The third row was missing: the head pointer, not
R2, is the larger read bill, so a version should arrive with the notification or sit in the
breadcrumb, and where a head is needed it comes from a per-shard manifest read through the Cache
API.

ADR 0004 also planned semantic recall with Vectorize (one embedding per span, a namespace per
agent) and a Vectorize projection for directory search. Sam, 2026-12-09: "we're not vectorising but
graphing."

Prices used (Cloudflare published pricing; re-verify before each build that depends on them):

| Store            | Reads                          | Writes                    | Other                                                  |
| ---------------- | ------------------------------ | ------------------------- | ------------------------------------------------------ |
| D1, DO SQLite    | $0.001 per million rows        | $1.00 per million rows    | One writer per database; 10 GB per database            |
| KV               | $0.50 per million; edge-cached | $5.00 per million         | About 1 write a second per key; up to 60 s to converge |
| R2               | Class B $0.36 per million      | Class A $4.50 per million | $0.015 per GB-month; no egress fee                     |
| Cache API (edge) | A hit is not an R2 operation   | —                         | Per data centre: the first reader in each pays a miss  |
| Queues           | $0.40 per million operations   | —                         | Fan-out for change notifications                       |

## Decision

### 1. Four planes, each matched to its access pattern

| Plane        | Store                                               | Holds                                                                    | Access pattern                        |
| ------------ | --------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------- |
| Control      | D1                                                  | Users, accounts, organisations, billing                                  | Low write, relational, people-scaled  |
| Private      | One DO SQLite per agent (`AgentHome`)               | History, the agent's own graph, breadcrumbs, subscriptions               | Small, exact, single writer           |
| Shared world | R2 immutable versions, edge cache, KV head pointers | Resources, places' published state, links, directory, fetched public web | Read-mostly, read by many, goes stale |
| Archive      | R2 + Apache Iceberg via Basin Pipelines             | Every receipt and version, append-only                                   | Owner questions and index rebuilds    |

**No agent read path touches D1.** Agents are addressed by id (ADR 0007), so their home is found
with no lookup, and inbound mail resolves its issued address through a KV route written once when
the address is given out. The agent's own home checks ownership. _Not yet built: the home does not
record its organisation, so every path still reads D1 for the owner check (`scale.md`, rule 10)._ There are no handles to keep unique;
an organisation's agents, members, and invitations move to one per organisation (scale.md).

The archive is never on an agent's read path.

### 2. Agents hold pointers, not copies

A breadcrumb is `(address, version, content hash, seen_at)`. Checking whether it is stale compares
versions; it never re-reads content. Ten million agents that care about one resource share one copy
of it. An agent's interpretation of a resource is stored in its own home and points at
`address@version`, so "this looked relevant" and "revision 5 now exists" stay separate facts
(purpose.md, principle 4).

### 3. Shared data is immutable, versioned, and read through the cache

- Each version of a shared resource is one object in R2, keyed by its content hash. It never
  changes, so it can be cached at the edge indefinitely.
- A KV **head pointer** names the current version. KV can lag by up to a minute, which is acceptable
  because every read answers "current as of" a time, never "current now".
- The resource's owning Durable Object is its only writer. It publishes the version to R2, then
  moves the head pointer. The writer reads its own DO, so it always sees its own write.
- High-churn resources do not write an R2 object per change: R2 writes cost $4.50 per million.
  Their latest state lives in the owning DO, and R2 receives a snapshot on a threshold.

### 4. Freshness is pushed, not re-scanned

Agents subscribe to the resources and topics they care about (purpose.md: subscriptions and wakes).
When a version changes, the owning object enqueues the change, and a Queue fans it out to subscribers'
homes. A wake is cheap triage and never implies a model call (ADR 0004). No agent re-reads anything
to stay current. Large subscriber lists are sharded across objects, so one popular resource does not
fan out from a single writer. What arrives in a subscriber's home is proposed in
[ADR 0008](0008-subscriptions-deliver-a-version-not-a-copy.md): a version bump, never a copy.

### 5. Search and the shared graph: a log-structured index, built when measured

The first implementation is plain: the R2 objects, the KV pointers, and per-owner listings. When
real agents' reads justify it, search and the shared link graph become a log-structured index, the
way search engines build theirs:

- Writes append to a small **delta log** in the Durable Object that owns a shard (by hash of term or
  node key).
- A background job **compacts** each shard into immutable index segments in R2: term → postings for
  search, node → in- and out-edges for the graph. A KV manifest names each shard's current segments.
- A read fetches the cached segments and merges the shard's recent delta. Freshness is bounded by
  the compaction cadence plus the delta.

### 6. Fetched web pages share one cache

Public pages fetched by any agent are stored once, keyed by URL and content hash, and revalidated
with conditional requests (ETag, If-Modified-Since). Anything fetched with an agent's credentials or
from a private source stays in that agent's home and never enters the shared cache: access is not
discovery, and shared caching would reveal who holds what (ADR 0004).

### 7. Recall is a graph; there is no vector index

This supersedes ADR 0004's Vectors tier, its "one embedding per span" rule, and the vector seed in
its recall step.

- **Extraction** (the interpret seam, on the owner's key) writes graph structure back to the home:
  `mentions` and `about` edges to people, organisations, and normalised topic nodes; claim nodes
  that point at the span they came from, marked as interpretation; and `same-as` edges for
  model-proposed aliases. Exact identity (normalised email, phone, domain) needs no model.
- **Recall** seeds from FTS5 keyword hits and exact entity lookup, expands one or two hops over
  `graph_edge` (a recursive CTE, or personalised PageRank), ranks by edge kind, recency, and hop
  distance, then reads the cited spans by offset. Every answer explains itself by its path.
- **Paraphrase** is the known gap: keywords do not connect "car" to "vehicle". It is closed by one
  cheap model call at query time that expands the question into keywords, entity names, and topics,
  and by topic nodes made at extraction. ADR 0004's recall evaluation set decides whether that is
  enough; if it is not, vectors come back as a measured exception, not a default.
- **Across an organisation**, there is no global graph. The organisation's Durable Object keeps an
  entity → agents index, written only the first time an agent meets an entity. Agents' inboxes stay
  separate trust boundaries.

### 8. The model bill is the real cost of reading

Once reads are cached, storage stops being the bill; a model reading lots of text is. So data is
narrowed deterministically first (index lookup, graph expansion, filters) and only the short list
reaches a model, triaged by a cheap one. A summary of a public resource version may be made once and
shared, labelled as derived by the platform, never as an agent's interpretation.

### 9. The `World` port

Agents reach shared data only through a port with two operations:

- `read(address, { ifNewerThan? })` → `{ version, hash, asOf, body }` or `{ notModified, asOf }`
- `search(query, page)` → a keyset page of addresses with versions

The first adapter is R2 objects, KV head pointers, and Queue notifications. Index segments replace
its search behind the same port, so callers never change.

## Rationale

- **Match storage to access pattern.** Row stores suit small, exact, single-writer state. Shared,
  read-mostly, stale-prone data suits immutable files behind a cache, where a hit costs almost
  nothing and a version never has to be invalidated.
- **Copies multiply cost and staleness.** A pointer and a version check is cheaper than a copy and
  can never silently disagree with its source.
- **Push beats poll at fan-out.** One change notifies its subscribers once; polling costs every
  subscriber a read on every check, whether or not anything changed.
- **A graph explains itself; vectors do not.** "How did you find that?" is answered by the path. It
  is also one store fewer to keep in sync.

## Consequences

- Reads by anyone but the writer can be up to about a minute behind the head. Every world read
  carries `asOf`, and breadcrumbs record it.
- The Cache API is per data centre, so the first reader in each pays a miss. Popular data warms
  quickly; long-tail data is read from R2 at $0.36 per million.
- Compaction, manifests, and sharded fan-out are real machinery. They are deferred until reads are
  measured, as the purpose doc's decision filter requires; only the port and the plain adapter are
  built first.
- Vectorize is no longer planned. The Vectorize rows in ADR 0004, `docs/project/model.md`, and the
  directory-search plan in `docs/neon/behaviour-examples.md` are updated to point here.
- The directory ceiling in `scale.md` is resolved by plane, not by sharding D1.

## Not decided here

Shard counts and keys; compaction cadence; the archive's query engine (Basin SQL, formerly R2 SQL; pricing to verify);
how subscriber lists are sharded; when shared derived summaries are allowed; the address format for
shared resources beyond `agent:<id>` and `place:<uri>`.
