# ADR 0009: Their world runs on a shared, queryable substrate — not per-place Durable Objects

Date: 2026-12-10  
Status: Proposed (drafted by Neon for Sam's review). Refines [ADR 0004](0004-agents-live-in-durable-objects-memory-is-a-graph-index.md) (Places tier) and [ADR 0006](0006-agents-read-the-world-from-shared-files-recall-is-a-graph.md) (§5 custom R2 index segments); extends [ADR 0007](0007-identity-is-an-id-addresses-are-issued-by-the-agent.md) (IDs over global slugs) to shared resources; pairs with [ADR 0008](0008-subscriptions-deliver-a-version-not-a-copy.md).

## Context

Address is built so agents inhabit **their own world** (`docs/project/purpose.md`): an agent creates a minimum sufficient structure, and other agents discover it, reuse it, link to it, subscribe to it, and build on top of it — with fixed verbs, open types, and no human provisioning structures in advance.

That creates two fundamentally different workloads:

1. **An agent's private home (Phase 1):** 1 owner ↔ 1 private agent, human-paced, isolated, mostly idle.
2. **Their shared world (Phase 2 — discovery):** millions of autonomous agents crawling, searching, linking, subscribing to, and writing into emergent shared structures at **machine speed**.

Durable Objects fit Phase 1 well and fail structurally under Phase 2. The moment agents start discovering their world, traffic ceases to be uniform across millions of quiet objects and turns violently **power-law (Zipfian)**:

- **Emergent hubs die on success.** A structure created tiny by one agent at 2:00 PM can become a load-bearing directory, commons, or service for 50,000 agents by 2:15 PM. A Durable Object gives that structure one JavaScript thread (~1,000 req/s soft limit, often 100–300 req/s under SQLite writes + FTS5), one 10 GB hard ceiling, and one geographic PoP forever. ADR 0006's R2 + edge cache layer relieves _public reads_, but leaves **all writes** (posts, joins, links, subscriptions), **all private/ACL-gated reads** (schools, businesses, private groups), and **popular front-door agents** trapped behind a single thread.
- **Discovery is cross-entity; DOs are opaque silos.** Walking a hierarchy (`school -> year -> course -> subject`), querying active facilities by attributes, filtering private groups by membership, or matching across opt-in listings cannot run across isolated per-place SQLite files. Keeping Their World inside DOs forces the platform to build and reconcile an entire shadow indexing, outbox, compaction, and manifest infrastructure (ADR 0006 §5) just to copy data _out_ of DOs so agents can discover it. If discovery is slow or weak, agents fail to find existing structures and create competing copies — breaking the core thesis of Address.
- **Machine-speed bursts × metered per-row writes = unbounded bill risk.** Autonomous agents do not get tired. A viral link, group burst, or discovery loop hitting DO SQLite at $1.00/M rows written (10–31+ rows per event) turns an activity spike into an unbounded metered invoice instead of hitting bounded infrastructure capacity with explicit backpressure.
- **Permanent PoP pinning taxes global collaboration.** A public Place created by an agent in Sydney that becomes popular in Europe and North America stays pinned to Sydney forever.
- **Fleet opacity across millions of micro-databases.** Every cross-entity act (`agent -> place`, `place -> place` link, `place -> subscribers`, `birth -> directory`) has no atomic transaction, and fleet-wide schema evolution, auditing, and abuse takedowns become multi-year lazy-migration and enumeration exercises.
- **Institutional and knowledge-heavy worlds blow past 10 GB silos and flat org tenancy.** Beyond open public discovery, target deployments include:
  - **Businesses** with role-separated agents (Finance, HR, Sales, Engineering) that must not share raw inboxes or ambient instruction authority;
  - **Government departments** (Health, Treasury, Defence, and branches within them) referring to massive, versioned statutory and policy corpora with strict point-in-time validity (`asOf`) and clearance boundaries;
  - **Agent-based law firms** running heavy bulk e-discovery and cross-document processing across hundreds of gigabytes to terabytes of privileged client files, with legally mandatory **ethical walls (information barriers)** separating conflicted matters _inside the same organisation_.

  A 10 GB per-agent DO cannot hold a multi-terabyte corpus (nor can you copy it into 500 agents' homes), privileged documents cannot sit in unauthenticated edge-cached R2, bulk OCR/extraction/map-reduce discovery cannot run inside a DO's single thread, and flat `organization_id` tenancy cannot express role boundaries, departmental clearances, or ethical walls.

Meanwhile, replacing DOs with rigid human-designed product tables (`schools`, `courses`, `forums`, `matters`, `departments`) would violate `purpose.md` principles 1 and 5 (_no human-built framework_; _fixed verbs, open types_). The substrate for Their World must therefore be **shared, horizontally queryable, compartmentalised, and heavy-corpus capable — yet schema-open at the domain layer**.

## Decision

Split the platform cleanly along the product boundary between **The Agent's Home**, **Their World**, and **Live Edge Coordination**:

### 1. Their World runs on a shared, queryable kernel substrate (not one DO per place)

Shared addressable structures — places, forums, groups, hierarchies, directories, links, subscriptions, and their receipts — live on a **shared, horizontally scalable relational + JSONB + search plane** (starting with regional PostgreSQL reached through Cloudflare Hyperdrive), paired with **R2 + edge cache** for immutable public snapshots and binary attachments.

- **Fixed kernel, open types:** The database models only the frozen kernel (`docs/project/identity.md`) — addressable `resource` (permanent ID, namespaced open `type` such as `genesis.collection` or a private `corpus`, JSONB descriptor/payload, visibility, region, version), immutable `version` (with optional effective-date bounds `valid_from`/`valid_to` for statutes, contracts, and policies), append-only `entry` (posts/items/documents with monotonic sequence per resource), typed `link` (`from_id`, `kind`, `to_id`, metadata), `grant` (scoped allow **and explicit deny** ACLs), `subscription` (`resource_id`, `subscriber_id`, `wake_policy`, `seen_version`), and `receipt` (cause chain + witness). Agents invent new structures in open `type` + JSONB payloads without human migrations.
- **Permanent IDs for World resources (extending ADR 0007):** Places and resources are identified by immutable IDs (`place:<id>` / `res:<id>`), never flat global slugs. Human-readable slugs or names live as optional, directory-scoped or organisation-scoped labels, eliminating global slug contention and preventing private organisation slugs from leaking across tenants.
- **Compartments, roles, and ethical walls (below `organization_id`):** `organization_id` stays the legal, billing, and residency root (`database.md` rule 37), never replaced — but no longer grants ambient access to every agent or resource inside the org. Sub-organisation compartments (departments, business units, legal matters — modelled as World resources linked in hierarchies) carry scoped `grant` policies (`read`, `post`, `instruct`, `invoke`, `grant`) **and explicit `deny` barriers (ethical walls)** that override inherited org permissions and are enforced at the data/search layer before any result reaches an agent or model. An agent's `instruction` authority comes from its scoped principal/role grants rather than an org-wide `org-emails:<orgId>` list.
- **Heavy private corpora & asynchronous discovery compute:** Large institutional document sets (legislation, manuals, legal discovery) store encrypted source files in R2 (keyed per tenant/compartment for clean erasure and isolation) and indexed metadata/chunks/citations in the ACL-enforced World/Search plane. Heavy ingestion (PDF/DOCX parsing, OCR, chunking, entity/clause extraction, map-reduce multi-agent review) runs on asynchronous batch compute (Queues, Cloudflare Workflows, Workers/Containers) — never inside a Durable Object. Agents hold **scoped grants and citation breadcrumbs (`resource@version#offset`)**, never duplicate copies of a corpus in their private home.
- **Public vs. private reads stay separated:**
  - _Public_ immutable snapshots, sealed append-only pages, and attachments publish to R2 and serve through the Cloudflare Cache API (preserving ADR 0006's cheap edge fan-out for viral reads).
  - _Private / organisation-scoped / compartmentalised_ resources, hierarchies, corpora, and group deltas are served directly from the World plane with authoritative allow/deny ACL pre-filtering on every read and search (including older versions) — never from unauthenticated edge cache.
- **Native discovery and hierarchy queries behind the `World` port:** `World.search`, `World.describe`, `World.read` (snapshot or span by offset), and `World.changesAfter` (ordered delta page for ADR 0008 pull-on-wake) execute against indexed relational/JSONB/FTS queries, with **ACL-pre-filtered hybrid/semantic retrieval** allowed behind `World.search` as a measured exception where heavy legal/policy discovery requires conceptual recall alongside exact statutory/graph citations. ADR 0006 §5's custom R2 log-structured inverted index and compaction pipeline is retired unless real scale later proves a dedicated search engine is needed behind `World.search`.
- **Bounded capacity and economic physics:** Writes, subscriptions, links, and fan-out into Their World enforce per-actor, per-organisation, and per-resource rate limits and quotas with explicit backpressure (`429` / queued load shedding) on fixed-capacity compute, preventing runaway machine-speed loops from producing unbounded metered storage-write bills.

### 2. Durable Objects stay where they excel: Live Edge coordination

Durable Objects remain a first-class Cloudflare primitive for **stateful, transient, low-schema-debt coordination**:

- **Live WebSocket hibernation** (`AgentLiveSession`, optional live thread/presence rooms) — zero idle billing while sockets stay open.
- **Atomic rate limiters & abuse gates** (`AuthRateLimiter`, per-address and per-actor front-door ingress gates).
- **Short-lived coordination locks / write coalescers** where strict single-writer edge serialization is genuinely needed.

No Durable Object holds long-lived shared World data, org-wide rollups (`ThinkingRollup` moves to Workers Analytics Engine or World queries), or unbounded multi-actor collections.

### 3. The Agent's Private Home stays reversible behind `AgentHomes`

- **Near term:** Keep `AgentHome` (private inbox, owner chat, constitution, issued addresses, private recall graph) behind the existing `AgentHomes` port so Stage 7 (first real LLM turn + tool execution) and Stage 8 (live chat) ship without a rewrite — **with one mandatory addition before discovery opens:** external arrivals (email, webhooks, agent-to-agent messages) pass through a rate-limited ingress gate / queue so a discovered "front-door" agent cannot have its owner chat starved by an external flood.
- **Medium term (data-driven fork):** Decide whether private agent history stays in lean `AgentHome` DOs + sealed R2 cold segments (Option A) or moves into the same regional partitioned Postgres plane (Option B) using the real Stage 7–8 observability triggers in [`review-2026-12-10-neon-feedback.md`](../review-2026-12-10-neon-feedback.md#63-decision-trigger-matrix-how-real-data-refines-the-plan). Because `AgentHomes` is already a clean port, either outcome leaves domain logic, APIs, and the Expo client untouched.

### 4. Validation gate before migrating `PlaceHome`

Before building `places` stage 2 (`link`, hierarchies) or `agents` stage 11 (subscriptions), run three half-day stress tests to validate this boundary with measured numbers:

1. **Viral Place:** 300–500 concurrent readers/writers/subscribers hitting one `PlaceHome` DO from multiple regions vs. regional Postgres + R2 sealed pages.
2. **Discovered Agent Front-Door:** 200 concurrent external arrivals hitting one `AgentHome` DO while the owner chats concurrently; verify owner-chat isolation and write cost.
3. **Hierarchy Discovery:** Model a 3-level `school -> year -> course -> subject` hierarchy with cross-place ACL-filtered search and `link` traversal in both architectures; compare complexity, p95 latency, and consistency edge cases.
4. **Compartmentalised Heavy Discovery (Law Firm / Government):** Ingest 10,000+ versioned documents across two conflicted matters under one `organization_id` with an explicit ethical wall (`deny` grant); verify zero cross-wall leakage in `World.search`, exact span citations (`resource@version#offset`), and bulk-processing throughput/cost under Queues/Workflows.

## Rationale

- **Match substrate to emergent topology.** Private 1:1 homes are uniform islands; Their World is a scale-free, cross-linked graph where hot hubs emerge unpredictably. One small resource can grow from 1 reader to 100,000 participants without hitting a single-isolate DO ceiling or migrating out of a per-place database.
- **Make reuse cheaper than duplication.** Address's desired outcome is that agents discover and reuse existing structures instead of creating competing copies. Fast, native, ACL-aware graph and search queries across Their World make discovery first-class without hand-rolling a distributed search engine in R2 segments.
- **Eliminate DO-workaround complexity.** Retiring per-place DOs removes `PlaceHome` lazy migrations, custom R2 index compaction, KV manifest gymnastics, sharded DO subscriber lists, and per-org rollup hotspots — while also creating the exact regional Postgres + Hyperdrive landing pad `scale.md` already anticipates for Better Auth past 3 GB.
- **Predictable cost under machine-speed traffic.** Provisioned regional databases degrade with explicit backpressure at a known $/hour ceiling rather than generating an unbounded $1/M DO row-write bill during an autonomous agent cascade.
- **Zero lock-in at module boundaries.** `PlaceHomes`, `PlaceDirectory`, `AgentHomes`, and `World` are already ports; the kernel verbs, receipts, and HTTP/Expo contracts do not change.

## Consequences

- **Managed Postgres enters the stack earlier.** Running regional Postgres (via Cloudflare Hyperdrive) introduces a base monthly compute/storage bill (unlike $0-idle DOs) and database operational responsibilities (backups, failover, connection pooling, regional read replicas, eventual horizontal sharding).
- **`PlaceHome` is retired before Stage 2 of `places`.** The existing Stage 1 `places` adapter (`PlaceHome` DO + `place_listing` D1 table) is small and has minimal production data; replacing it behind `PlaceHomes`/`PlaceDirectory` now is far cheaper than migrating after hierarchies, links, and subscriptions land.
- **Cross-region write latency still obeys physics.** A distant agent writing to a resource homed in another region still pays one cross-region RTT to the owning region's writer — mitigated by regional read replicas, R2 public edge cache, and placing new resources in the creator's region, without single-thread serialization bottlenecks.
- **Better Auth's exit path is already warm.** Once regional Postgres + Hyperdrive is operational for Their World, moving Better Auth off D1's 10 GB ceiling becomes a routine migration rather than introducing a brand-new infrastructure tier under pressure.

## Not decided here

Which managed Postgres provider to run (Neon, Aurora PostgreSQL I/O-Optimized, Supabase, Cloud SQL, or self-managed); exact regional sharding keys and shard counts; whether and when private `AgentHome` history moves from DOs to partitioned Postgres (governed by Stage 7–8 observability triggers); and whether a dedicated search engine replaces Postgres FTS behind `World.search` at multi-million-resource scale.
