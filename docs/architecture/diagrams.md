# Architecture diagrams

Status at 2026-12-09, after merging chat, per-agent thinking and the unified inbox, and after ADR 0006
(shared world plane; recall is a graph, no vectors).
Colours mark status: **built** (green), **built but not live** (amber: needs a domain, a gateway, or
a classifier model), and **planned** (grey, dashed). Source of truth for decisions remains the ADRs in `decisions/`.

## 1. System overview

```mermaid
flowchart LR
  classDef built fill:#d7f0dd,stroke:#2f7a45,color:#123
  classDef building fill:#fbe9c6,stroke:#a86b00,color:#321
  classDef planned fill:#eeeeee,stroke:#888,stroke-dasharray:4 3,color:#333

  subgraph Clients
    Expo["Expo app (Neon)"]:::building
    Web["Web console /app"]:::built
    Outside["Outside agents over HTTP"]:::planned
  end

  subgraph Inbound["Inbound channels"]
    Mail["Email to issued addresses<br/>@agents.i-me.live"]:::built
    Hook["Signed webhook /hooks/agents/id"]:::built
    Voice["Voice transcripts"]:::planned
  end

  Worker["Worker: SvelteKit app + JSON API<br/>i-me.live"]:::built

  subgraph Cloudflare["Cloudflare storage and compute"]
    D1[("D1 address-db<br/>users, orgs, sessions,<br/>agent + place directory")]:::built
    AH[["AgentHome DO, one per agent<br/>profile, receipts, inbox items,<br/>edges, FTS5, outbox"]]:::built
    PH[["PlaceHome DO, one per place"]]:::built
    TL[["ThinkingLedger DO, one per agent<br/>model settings, budget, usage"]]:::built
    Roll[["Org usage rollup DO"]]:::built
    Q["Turns Queue + consumer<br/>/hooks/turns (stage 6)"]:::built
    R2[("R2 address-files<br/>attachments")]:::built
    KV[("KV<br/>sessions, mail routes;<br/>planned: head pointers")]:::built
    World[("Shared world plane<br/>R2 immutable versions +<br/>edge cache (ADR 0006)")]:::planned
  end

  subgraph Brain["Thinking on the owner's key"]
    Screen["Workers AI<br/>prompt-injection screen"]:::building
    AIG["AI Gateway 'address'<br/>logs, cost, guardrails"]:::building
    OR["OpenRouter<br/>owner's API key"]:::built
    Models["Claude Haiku / Sonnet / Opus 5.5,<br/>fallbacks"]:::built
  end

  Expo --> Worker
  Web --> Worker
  Outside -.-> Worker
  Mail --> Worker
  Hook --> Worker
  Voice -.-> Worker
  Worker --> D1
  Worker --> AH
  Worker --> PH
  AH --> R2
  AH -. turn .-> Q
  Q -.-> TL
  TL --> Roll
  Q -. think .-> Screen
  Q -. think .-> AIG
  AIG --> OR --> Models
  Worker --> KV
  AH -. read address@version .-> World
  World -. change pushed .-> Q
```

## 2. A chat turn, end to end

Delivery never waits for the model. Since agents stage 6 the whole turn is built: the home hands a
pointer to the turns Queue, and the consumer thinks on the `plan` route and may propose one action
(`features/agents/stage6/docs/plan.md`). `bun run dev` keeps the placeholder "received" reply. The
live socket is next (stage 8).

```mermaid
sequenceDiagram
  autonumber
  participant App as Expo app / web
  participant W as Worker
  participant H as AgentHome DO
  participant Q as Turns Queue consumer
  participant T as think() + ThinkingLedger
  participant G as AI Gateway, OpenRouter

  App->>W: POST /api/agents/scout/messages {body, clientId}
  W->>H: send(message)
  H->>H: store item once, post receipt, outbox turn (one transaction)
  H-->>App: 202 {message: delivered, receipt}
  H->>H: alarm runs deliverOutbox, Turns.begin(turn)
  Note over H: bun run dev keeps placeholderTurns ("received")
  H-->>Q: enqueue {agentId, messageId}, status thinking
  Q->>H: turnContext(messageId): parts tagged by trust, tainted
  Q->>T: think(agent, task=plan, messages tagged by trust)
  T->>T: route by agent settings, reserve worst-case cost
  T->>T: screen untrusted content
  T->>G: chat/completions, owner key, metadata org+agent
  G-->>T: text + usage + cost
  T->>T: settle actual cost, push daily total to org rollup
  T-->>Q: reply, proposal, or refusal (budget_used, no_key, screened)
  Q->>H: settle(messageId, outcome), or propose then dispatch to the place and complete
  H->>H: reply item, receipt caused by owner's message
  App->>W: GET /messages?after=cursor (poll, WebSocket planned)
  W-->>App: owner message answered + agent reply
```

## 3. Unified inbox and recall graph (ADR 0004)

Every channel lands in the same item store. Arrival is cheap and exact. Interpretation happens later
and is labelled as a claim. Recall walks the graph; there is no vector index (ADR 0006).

```mermaid
flowchart TB
  classDef built fill:#d7f0dd,stroke:#2f7a45,color:#123
  classDef building fill:#fbe9c6,stroke:#a86b00,color:#321
  classDef planned fill:#eeeeee,stroke:#888,stroke-dasharray:4 3,color:#333

  Chat["chat"]:::built --> Trust
  Email["email, via an issued address"]:::built --> Trust
  Hook["webhook"]:::built --> Trust
  Voice["voice transcript"]:::planned --> Trust

  Trust{"Trust rule<br/>owner session, owner's verified email,<br/>agent's own webhook secret"}:::built
  Trust -->|yes| Instr["trust = instruction"]:::built
  Trust -->|no| Content["trust = content<br/>never followed as instructions"]:::built

  Instr --> Item
  Content --> Item

  subgraph Home["AgentHome SQLite, on arrival, no model call"]
    Item[("item<br/>stored once by content hash")]:::built
    Rcpt[("receipt<br/>what happened, cause chain")]:::built
    Edge[("edge<br/>reply-to, from, sent-to,<br/>in-locale, caused-by")]:::built
    Ent[("entity<br/>person:, agent:, hook:, place:")]:::built
    FTS[("FTS5 external-content index")]:::built
  end

  Item --> Rcpt
  Item --> Edge --> Ent
  Item --> FTS
  Item -. interpret seam .-> X

  subgraph Later["Extraction, queue consumer, fallible, owner's key"]
    X["screen, split spans,<br/>extract entities, topics, claims"]:::planned
    Sem["semantic edges back into the home<br/>mentions, about, claims, same-as"]:::planned
  end
  X --> Sem --> Edge

  subgraph Recall["Graph recall, no vectors (ADR 0006)"]
    Seed["seed: FTS5 hits, exact entities,<br/>query expanded by one cheap call"]:::planned
    Hop["expand 1-2 hops over graph_edge"]:::planned
    Rank["rank by edge kind, recency, hops;<br/>read cited spans"]:::planned
  end
  FTS --> Seed
  Ent --> Seed
  Seed --> Hop --> Rank

  Search["GET /api/agents/h/inbox?q=&channel=&author=&locale="]:::built
  FTS --> Search
  Edge --> Search
```

## 4. Thinking: per-agent models, routing, and cost

```mermaid
flowchart LR
  classDef built fill:#d7f0dd,stroke:#2f7a45,color:#123
  classDef building fill:#fbe9c6,stroke:#a86b00,color:#321

  subgraph Agent["ThinkingLedger for agent scout"]
    S["Settings<br/>model per task + fallbacks,<br/>daily budget"]:::built
    R["Reservations<br/>worst-case hold"]:::built
    U[("Usage rows 35 days,<br/>daily totals 400 days")]:::built
  end

  Task["task: reply / classify /<br/>summarise / plan / reason"] --> Route{"route()"}:::built
  S --> Route
  R --> Route
  Route -->|reply, classify, plan| Haiku["Haiku 5.5<br/>$0.10 in / $0.50 out per Mtok"]
  Haiku -. plan fails .-> Gemini["Gemini 3.8 Flash"]
  Gemini -. plan fails .-> Sonnet["Sonnet 5.5<br/>$2 / $10"]
  Route -->|reason| Opus["Opus 5.5<br/>$4 / $20"]
  Route -->|over budget| Refuse["refusal: budget_used"]
  Haiku -. fails .-> FB["fallback model<br/>DeepSeek V4.1 Flash"]
  U -->|daily totals| Roll[("Org rollup<br/>owner's overview")]:::built
```

## 5. Prompt-injection defence, in layers (ADR 0005)

```mermaid
flowchart TB
  classDef building fill:#fbe9c6,stroke:#a86b00,color:#321
  classDef built fill:#d7f0dd,stroke:#2f7a45,color:#123

  L1["1. Trust boundary<br/>only the owner and the agent's signed webhook instruct;<br/>everything else is content"]:::built
  L2["2. Spotlighting<br/>content never in the system role;<br/>wrapped in a labelled untrusted block"]:::built
  L3["3. Screening<br/>Workers AI classifier flags suspect content;<br/>flag recorded as an interpretation"]:::building
  L4["4. AI Gateway guardrails<br/>backstop; code 2016/2017 becomes refusal 'screened'"]:::built
  L5["5. Cause-chain rule<br/>a side-effecting action must trace through receipts<br/>to an authorised instruction"]:::built
  L1 --> L2 --> L3 --> L4 --> L5
```

## 6. Four planes, each matched to its access pattern (ADR 0006)

Agents read far more than they write, and many read the same shared data. Row stores bill per row,
so shared data lives in immutable files behind the cache, and no agent read path touches D1.

```mermaid
flowchart LR
  classDef built fill:#d7f0dd,stroke:#2f7a45,color:#123
  classDef planned fill:#eeeeee,stroke:#888,stroke-dasharray:4 3,color:#333
  classDef risk fill:#f6d5d5,stroke:#a33,color:#300

  subgraph Control["Control: D1, people-scaled"]
    App[("users, accounts, orgs, billing")]:::built
    Dir[("agent + place directory<br/>10 GB cap, one writer")]:::risk
  end
  subgraph Private["Private: one DO per agent"]
    Home[["history, own graph,<br/>breadcrumbs, subscriptions"]]:::built
  end
  subgraph Shared["Shared world: read-mostly, read by many"]
    Head[("KV: mail routes (built),<br/>resource heads")]:::planned
    Files[("R2 immutable versions<br/>+ index segments")]:::planned
    Cache["edge cache"]:::planned
  end
  subgraph Archive["Archive"]
    Ice[("Iceberg in R2 via Pipelines<br/>every receipt and version")]:::planned
  end
  NewDir[["org DO<br/>(agents, members)"]]:::planned

  Dir -. move by job .-> NewDir
  NewDir --> Head
  Home -->|receipts stream| Ice
  Ice -. rebuild indexes .-> Files
  Cache --> Files
```

## 7. How an agent reads the world (ADR 0006)

Pointers, not copies; push, not poll. The first build is the plain path; index segments and
compaction come when reads are measured.

```mermaid
sequenceDiagram
  autonumber
  participant A as Agent home (DO)
  participant KV as KV head pointer
  participant C as Edge cache
  participant R2 as R2 versions
  participant O as Owner DO (resource / shard)
  participant Q as Queue fan-out

  A->>KV: World.read(address, ifNewerThan: v4)
  KV-->>A: head is v5 (as of t)
  A->>C: get address@v5 by content hash
  C-->>A: hit (no R2 operation)
  Note over C,R2: miss: one R2 read at $0.36/M, then cached
  A->>A: breadcrumb (address, v5, hash, asOf t)
  O->>R2: publish v6 (immutable)
  O->>KV: move head to v6
  O->>Q: changed address v6
  Q-->>A: wake subscriber (cheap triage, no model)
```
