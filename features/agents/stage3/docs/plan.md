# Agents — stage 3 plan

| Field     | Value                                                                                                                         |
| --------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Feature   | `agents`                                                                                                                      |
| Stage     | `stage3` — the unified inbox, graphed for search and recall                                                                   |
| Owner     | `agents` bounded context (`src/lib/modules/agents/`)                                                                          |
| Type      | Vertical slice                                                                                                                |
| Decisions | [ADR 0004](../../../../docs/architecture/decisions/0004-agents-live-in-durable-objects-memory-is-a-graph-index.md) — accepted |

## Outcome

Everything that reaches an agent — chat, email, a signed webhook, a voice transcript — lands in one
**item** store in its home (ADR 0004's "source", stored once), with a `post` receipt, its structural
edges, and its entities, synchronously and with no model call. The owner searches it all in one
place and recalls by graph: everything from a person, the thread an item came from, and what an item
caused. Trust is decided on arrival: only the owner's session, the owner's verified address on
authenticated mail, and the agent's own webhook secret give instructions. Everything else is content.

## Scope

- One `item` table replaces chat's `message` table (home migration 4 moves the rows, ids, order, and
  change-feed cursors intact). Chat endpoints are unchanged: messages are chat items projected to
  the `Message` shape.
- `edge` and `entity` tables; FTS5 external-content index over items, kept in step by triggers.
- `GET /api/agents/<handle>/inbox?q=&channel=&author=&locale=&before=&limit=` and
  `GET /api/agents/<handle>/inbox/<id>`.
- Webhook: `POST /hooks/agents/<handle>`, HMAC-SHA256 signed with a per-agent secret held in the
  home; `GET`/`POST /api/agents/<handle>/hook` to view and rotate it; a section on the agent page.
- Email: the Worker's `email` export, routed by `<handle>@<AGENT_EMAIL_DOMAIN>`; a small MIME reader
  in the domain (no dependency); raw message and attachments in R2.
- Voice: the channel and its ingestion contract (`ports/voice.ts`, `receiveTranscript`). No provider.
- The interpret seam: a watermark, and an `Interpreter` port the outbox alarm calls once one exists.
- The agent page gains an Inbox section (search, channel filter, item view with its graph) and an
  Addresses section (email address, webhook URL and secret).

## Non-goals

Extraction (spans, entities and claims by a model, embeddings, Vectorize), prompt-injection
screening, acting on an instruction (stage 4), sending email, a telephony provider, attachment
download, choosing the agent email domain, the Agents SDK, and an inbox change feed or push.

## Dependencies

None new. `AGENT_EMAIL_DOMAIN` (empty: email off) and a Cloudflare Email Routing catch-all to the
Worker are needed before real mail arrives; the domain is not chosen yet.

## Schema (home migration 4)

```text
item    n INTEGER PK (arrival number, FTS rowid) · id TEXT UNIQUE · channel · locale · author · trust
        subject? · body · content_hash · external_id? · attachments JSON? · meta JSON?
        received_at · cause_id? → item.id · seq? (chat feed) · status? · reason? · receipt_id → receipt
        indexes: (external_id, author) UNIQUE · (author, n) · (locale, n)
                 (seq) UNIQUE WHERE channel = 'chat' · (cause_id) WHERE cause_id IS NOT NULL
edge    (from_key, kind, to_key) PK, WITHOUT ROWID · item_id · created_at · index (to_key, kind)
entity  key PK, WITHOUT ROWID · label? · first_seen · last_seen · items
secret  name PK · value · created_at                       (the webhook signing secret)
item_fts  FTS5(subject, body) content='item' content_rowid='n', porter unicode61, columnsize=0
graph_edge  VIEW: item columns as from / in-locale / caused-by edges ∪ edge
receipt   + index (cause_id) WHERE cause_id IS NOT NULL    ("what did this cause")
```

**Edges that cost nothing.** `from` (author), `in-locale` (locale), and `caused-by` (cause) are item
columns whose indexes _are_ the edges, so they write no edge rows. The `edge` table holds only what
an item's own columns can't say: `reply-to` (email In-Reply-To, as `email:<message-id>`), `sent-to`
(other recipients), and `mentions` (agent and place addresses and email addresses written
literally). `graph_edge` reads both as one.

**Keys.** `user:<id>`, `person:<email>` (lower-cased), `hook:<source>`, `agent:<handle>`,
`place:<slug>`, `phone:<e164>`. Locales: `chat:owner`, `email:<thread root Message-ID>`,
`hook:<source>`, `call:<call id>`.

**Stored once.** The redelivery key is `(external_id, author)`: the sender's id (chat clientId,
Message-ID, webhook delivery id, `<call>:<segment>`) or, when the sender gives none, the content
hash. A redelivery returns the first arrival with `duplicate: true` and writes nothing. File bytes go
to R2 under `agents/<agentId>/files/<sha256>` (per agent: dedup never crosses an owner).

## Rows written per arrival

Cloudflare bills a row written for each table row and each index entry. Measured in workerd
(`wrangler dev`, the sum of `cursor.rowsWritten` over every statement, steady state after the first
arrival of each kind; 2026-12-09):

| Arrival                                                    | Rows written | Where they go (by construction)                                                 |
| ---------------------------------------------------------- | ------------ | ------------------------------------------------------------------------------- |
| Chat message from the owner                                | **14**       | item + 5 index entries, FTS5, receipt + 1 index, 2 entity upserts, 1 outbox row |
| Settling it with a reply (status change + reply + receipt) | **17**       | status/seq update, reply item + indexes, FTS5, caused receipt + 2 indexes, ...  |
| Webhook (no mentions)                                      | **10**       | item + 4 index entries, FTS5, receipt + 1 index, 1 entity (author = locale)     |
| Email: 1 other recipient, a reply-to, 1 mention            | **19**       | item + indexes, FTS5, receipt, 4 entities, 3 edges × (row + index)              |
| Redelivery of any of these                                 | **0**        | one indexed read                                                                |
| An inbox search                                            | **0**        |                                                                                 |

Each arrival also costs one Durable Object request. The difference from stage 2's chat message buys
search (FTS5), the author and thread indexes, and entities. Levers if it matters at scale: drop the
entity upsert for locales (−1 per arrival), skip `mentions` edges and answer mentions from FTS
instead (−2 each), or batch arrivals per wake. The interpret seam writes nothing per arrival.

## Trust

`trustOf(evidence)` in `domain/item.ts`, pure and decided once on arrival:

- chat from a signed-in member of the owning organisation → `instruction`;
- email whose topmost `Authentication-Results` says `dmarc=pass` aligned to the From domain, and
  whose From is one of the organisation members' addresses → `instruction`;
- webhook with a valid signature under the agent's secret → `instruction` (invalid ones are refused);
- voice when the provider verified the caller → `instruction`;
- the agent's own words, and everything else → `content`.

## The interpret seam

`ports/interpreter.ts`. The home keeps `meta.interpreted_through`, the last arrival number handed on.
Arrival writes nothing for it. When an `Interpreter` is set on `AgentHome`, each arrival arms the
alarm, and `deliverOutbox` hands every item past the watermark to it in batches, moving the
watermark only after a batch is accepted. Extraction (spans, entities, claims, embeddings into the
agent's Vectorize namespace, injection screening of `content`) plugs in there, in a Queue consumer.

## Delivery plan (test-first)

1. Domain: `item.ts` (channels, trust rule, keys, mentions, query parsing, FTS query building),
   `email.ts` (MIME reader, threading, sender authentication, address → handle), `hook.ts`.
2. Store: migration 4, `arrive`, `inbox`, `item`, the webhook secret, the watermark; chat on items.
   Tested on Node SQLite (`inbox-store.test.ts`, `agent-store.test.ts`), including the move of a
   stage 2 home.
3. Application: `receive-email`, `receive-hook`, `receive-transcript`, `rotate-hook`, `openHome`
   inbox reads (`arrivals.test.ts`).
4. Routes, the `email` handler in `worker.js` (through the internal `/hooks/mail` route), UI.
5. E2E `tests/e2e/agent-inbox.e2e.ts`, then a manual run with a signed webhook and a local email.
