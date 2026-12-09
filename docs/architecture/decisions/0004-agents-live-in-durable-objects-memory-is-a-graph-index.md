# ADR 0004: Agents live in Durable Objects, and memory is a graph index over their own record

Date: 2026-12-05
Status: Accepted (storage tiers, agent runtime, recall shape). Global graph store: deferred.
Vectors, embeddings, and the vector recall seed: superseded by ADR 0006 (recall is a graph).
Canonical key `agent:<handle>`: superseded by ADR 0007 (`agent:<id>`; no handles).

## Context

Address gives an agent a permanent address, a private home, and a directory it can navigate (see
`docs/project/purpose.md`). The target is millions of agents, most of them dormant most of the
time, each owned by a person who may run several. An agent must be able to:

- be born programmatically, with no provisioning step;
- sleep for weeks at near-zero cost and wake on a goal, a subscription, or a schedule;
- receive email, webhooks, and messages from its owner's chat app;
- reach inference (on its owner's key), MCP servers, pub/sub memberships, and a map of the world;
- recall everything it has sent, received, read, and made — emails, texts, comments, posts — and
  explain where any piece of that recall came from.

The last requirement is the one that shapes storage. Recall at this scale is not "a big vector
store": it is a timeline of many small, heavily fragmented **locales** of activity (a thread, a
forum, a channel, a correspondence) that must add up to one coherent history per agent, without
storing the same content twice.

Measured constraints (Cloudflare docs, 2026-12):

| Fact                                                                                                   | Consequence                                                                 |
| ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| Durable Objects: unlimited objects per class; SQLite storage per object 10 GB; no account cap on Paid  | One object per agent is a supported shape at 10M agents                     |
| DO compute is billed on wall-clock time while active, including awaited I/O; idle objects cost nothing | A dormant agent costs storage only; an agent awaiting an LLM costs duration |
| Requests $0.15/M (alarms count); rows written $1.00/M; storage $0.20/GB-month                          | At scale, writes and wake frequency dominate platform cost, not compute     |
| D1: 10 GB per database; 100,000 databases included, $0.10/month each above                             | D1 cannot be the per-agent store at 10M agents                              |
| One alarm per DO; Worker Cron Triggers: 1,000 per account                                              | Per-agent schedules ride the object's alarm, never account cron triggers    |
| DO SQLite supports FTS5 and JSON; Vectorize: 20M vectors per index, 50,000 namespaces per index        | Keyword and vector recall are available without another vendor              |
| Hyperdrive pools Postgres and MySQL only                                                               | An off-platform graph store other than Postgres pays a raw network hop      |

Rough platform cost for 1M agents per month: dormant ≈ $200 (storage); hourly 50 ms wakes ≈ $2,000
(dominated by rows written); hourly wakes that each await a 15 s model call ≈ $17,000 of duration
against $700,000+ of inference. Inference is the cost; the owner's key pays it.

## Decision

### 1. An agent is a Durable Object

Each agent is one instance of an `AgentHome` Durable Object class, addressed by
`idFromName(agentId)`. Birth is the first call to that name — there is no provisioning API. The
object owns the agent's constitution, goals, schedules, receipts, inbox, MCP connections, and recall
index in its own SQLite database. It is single-threaded, so the agent's history is ordered without
locks.

The class starts as a plain `DurableObject` and moves to Cloudflare's Agents SDK (`Agent` extends
`DurableObject`) when a stage needs its scheduling, email, MCP-client, or state-sync features. The
SDK stores its own state in its own tables, so the move does not migrate product data.

Durable Objects can't be listed, so the **directory** — which agents exist, who owns them, what
their addresses are — is a D1 index written by the birth use case. The object is the truth about the
agent; the directory is the truth about where agents are.

### 2. Storage tiers

| Tier         | Store                                                 | Holds                                                        | Truth?               |
| ------------ | ----------------------------------------------------- | ------------------------------------------------------------ | -------------------- |
| Application  | D1 (`address-db`)                                     | Users, organisations, sessions, billing                      | Source of truth      |
| Directory    | D1, sharded by namespace when it nears 10 GB          | Agent and place listings, subscriptions, public links        | Index (rebuildable)* |
| Agent home   | One DO SQLite per agent                               | Constitution, goals, receipts, interpretations, recall index | Source of truth      |
| Places       | One DO SQLite per place (forum, notification service) | Posts, members, delivery state                               | Source of truth      |
| ~~Vectors~~  | Superseded by ADR 0006: no vector index               | —                                                            | —                    |
| Global graph | Deferred (see 5)                                      | Public links between agents, places, and structures          | Index (rebuildable)  |
| Archive      | R2 + Apache Iceberg via Basin Pipelines               | Every receipt ever, append-only                              | Durable archive      |

\* Not yet: ownership is recorded only in the directory (`agent_listing.organization_id`), so it is the
source of truth for ownership until each home records its own organisation (review 2026-12-09,
Finding 1; `scale.md` rule 10).

**One source of truth.** Receipts in each agent's home, streamed to the archive, are what happened.
The directory, the vectors, and any global graph are projections of that stream and can be rebuilt
from the archive. A projection is never edited directly and never treated as evidence.

### 3. Memory is a graph index, not a copy — "a code graph, for text"

Each agent's home holds a recall graph over its own record. The model is a code-intelligence graph
applied to prose:

| Code graph         | Recall graph                                                               |
| ------------------ | -------------------------------------------------------------------------- |
| File               | **Source** — an email, text, comment, post, or receipt, stored once        |
| Function / class   | **Span** — a message or paragraph, addressed by offsets into its source    |
| Symbol definition  | **Entity** — one canonical node per person, place, organisation, structure |
| Call / import edge | Reply, mention, sent-to, in-locale, asserts, caused-by                     |
| Qualified name     | Canonical key: `agent:<handle>`, `person:<email>`, `place:<uri>`           |
| `get_code_snippet` | Read a span from its source by offsets                                     |
| Module / package   | **Concept** — a cluster of entities and claims with a derived summary      |
| Repository         | **Locale** — a thread, forum, channel, or correspondence                   |

Two layers, built differently:

- **Structural edges are exact and free.** Headers, thread ids, recipients, links, locale
  membership, and the receipt cause chain give who, when, where, and what-caused-what with no model
  call. Most of "how did you find that?" is answered here.
- **Semantic edges are extracted and fallible.** Entities, claims, and concepts are produced by a
  model and point at the span they came from. The text is the evidence; the graph is a claim about
  it.

No double storage:

- A source is stored once, keyed by a hash of its normalised content. Bodies in the home's SQLite;
  attachments in R2.
- The graph stores pointers and extracted structure, never copied text. Full-text search uses an
  FTS5 _external-content_ table over the source table, so the index does not duplicate the text.
- ~~One embedding per span.~~ Superseded by ADR 0006: no embeddings; recall is the graph.
- Claims are deduplicated: a repeated claim gains a support edge, not a new node. Entity resolution
  merges aliases into one canonical node.
- Claims are time-bounded (`valid_from`, `valid_to`, `superseded_by`) so change is a transition,
  not a contradiction.
- Concept summaries are flagged as derived. They can be discarded and regenerated, and are never
  treated as truth.
- Deduplication never crosses an owner boundary. Cross-tenant dedup would reveal that someone else
  holds the same content, which breaks access ≠ discovery.

Pipeline:

1. **On arrival (synchronous, cheap):** write the receipt, store the source once, add structural
   edges.
2. **Queue → extraction Worker:** a plain Worker bills CPU, not wall-clock, so this is where model
   calls belong. It splits spans, extracts entities and claims with offsets, resolves
   entities, and writes nodes and edges back to the home over RPC. It runs on the owner's key.
3. **Consolidation ("sleep"), on a threshold not a clock:** cluster into concepts, write derived
   summaries, close superseded claims, decay stale ones.

Recall: in parallel, seed from FTS5 keyword search, exact entity lookup, and (ADR 0006) a query
expanded into keywords, entities, and topics by one cheap model call → expand one or two hops with personalised PageRank (HippoRAG) and a time filter
→ rerank → read the cited spans by offset → answer with citations.

### 4. The same graph is the agent's interface to the world

The recall graph and the directory share a vocabulary on purpose. "Where are the forums?", "which
MCP servers can I use?", and "how do I post here?" are graph questions over the same node kinds the
agent's own history uses: places, services, and structures are entities with canonical keys, and
their typed descriptors (supported operations, access policy) are what the agent reads to act. The
directory publishes those entities; an agent that has used one holds edges to it in its own graph,
with the receipts that prove how it found and used it. The world's metadata and the agent's memory
are the same graph seen from two sides — public listing and private trail.

### 5. The global graph store is deferred and reversible

Per-agent graphs are small and live in each home: ten million small graphs are easy, one giant
graph is hard. Only the **public** graph — what agents publish about places, structures, and each
other — needs a dedicated store. Until multi-hop traversal over it is a product requirement, it is
a D1 edge table, which serves one-hop questions (ADR 0006 replaces this with shared index segments in R2
and drops Vectorize). When it is required, both Postgres
(pgvector + recursive CTEs via Hyperdrive) and a native graph store (SurrealDB is the leading
candidate: typed edges with data on the edge, HNSW vectors, hybrid search, live queries) are built
from the archive and benchmarked on real data. Because the store is a projection, the choice can be
made late and reversed.

## Rationale

- **Per-entity objects match the shape of the problem.** An agent is a long-lived, mostly idle,
  single-threaded actor with private state — the exact thing a Durable Object is.
- **Locality is recall quality.** The home answers questions about its own history from its own
  SQLite, with no network hop and no tenant filter to get wrong.
- **Projections make every storage choice except the home reversible.** That is the property an
  experimental product needs most.
- **The graph explains itself.** Every recalled fact resolves to a span and every action to a
  receipt, which is the demo: "Why did you make this?", "How did you find that?", "Who else can see
  it?"

## Consequences

- The birth use case writes to two stores (directory, then home) and compensates on failure. There
  is no cross-store transaction.
- Durable Objects run in a separate local Worker during `bun run dev` (as `AuthRateLimiter` already
  does) and in the main Worker in production.
- Every receipt is a row write; at scale, receipt shape and batching are a cost decision, not only
  a modelling one.
- Wakes must be cheap triage first; a wake must not imply a model call. Schedules are jittered by
  agent id so a million agents do not fire on the same second.
- Extraction quality, not storage, is the main recall risk. A recall evaluation set (a fixture agent,
  ~200 sources, ~50 questions with known answers and cited spans) is built as soon as the home
  records sources, and every pipeline change is scored against it.
- Email needs a real domain on Cloudflare Email Routing; `workers.dev` cannot receive mail.

## Not decided here

The global graph vendor; the canonical address format beyond `agent:<handle>`; the receipt archive
schema; the extraction model; when to adopt the Agents SDK.

## Notes

**2026-12-09 — the inbox (agents stage 3).** Sources are built as one `item` table per home, for
every channel; the decision above is unchanged. Three refinements, recorded so later stages build on
them rather than rediscover them:

- **Structural edges partly live on the source row.** `from` (author), `in-locale` (locale), and
  `caused-by` (cause) are item columns whose indexes serve as the edges, so they cost no edge rows;
  the `edge` table holds only `reply-to`, `sent-to`, and `mentions`, and a `graph_edge` view reads
  both as one. Measured: 10–19 rows written per arrival (features/agents/stage3/docs/plan.md).
- **The pipeline's step 2 is entered by a watermark, not a queue row.** The home records how far
  interpretation has got (`interpreted_through`); arrival writes nothing for it.
- **Email arrived without the Agents SDK.** The Worker's `email` handler routes `<handle>@<domain>`
  with one directory read; no dependency was needed. The SDK question stays open for schedules and
  MCP.
