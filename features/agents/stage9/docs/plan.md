# Agents — stage 9 plan

| Field    | Value                                                                                                                                                                                                                                                                                                                                                                                          |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Feature  | `agents`, with `thinking`                                                                                                                                                                                                                                                                                                                                                                      |
| Stage    | `stage9`: row diet and ledger, measured                                                                                                                                                                                                                                                                                                                                                        |
| Owner    | `agents` for the home (`agent-store.ts`, `deliver-outbox.ts`, `agent-home.do.ts`); `thinking` for the ledger and the rollup; composition for the measurement test only                                                                                                                                                                                                                         |
| Type     | Cost slice: the same behaviour, fewer rows written per turn. No new feature, no API change, no deploy-config change                                                                                                                                                                                                                                                                            |
| Order    | Taken before stages 7 and 8 (Sam, 2026-12-12), because stage 6 measured 53 rows per completed action against a trigger of 15                                                                                                                                                                                                                                                                   |
| Reviews  | [Scale review](../../../../docs/architecture/review-2026-12-09-scale-and-expansion.md) finding 4 (and 6 for the rollup); [Neon](../../../../docs/architecture/review-2026-12-10-neon-feedback.md) §2.2, §2.4, §6.3; [history-cost note](../../../../docs/architecture/agent-history-storage-cost-options.md) Option A; [`scale.md`](../../../../docs/architecture/scale.md) rules 4, 5, 11, 13 |
| Baseline | [`src/lib/composition/rows-per-turn.test.ts`](../../../../src/lib/composition/rows-per-turn.test.ts)                                                                                                                                                                                                                                                                                           |

## Outcome

A turn writes about a quarter fewer rows. A plain chat turn goes from 43 rows to 31, and a turn that
creates a forum from 52 to 40, in the home and the ledger combined. Nothing a person, a client, or
the consumer can see changes. Redelivery, idempotent settles, budget reservations, a zero budget
meaning no model call, action retries, and approvals all behave as they did in stage 6. Every
existing home and ledger migrates itself when it next wakes, and loses nothing. The rollup needs no
migration.

The stage also measures where the floor is. **15 rows per turn is not reachable** while a turn
stores what it stores today: two searchable chat items, three receipts, and an action. The floor for
that record is about 30 combined. Going lower means storing less, and that is a product decision for
Sam, listed under "Needs Sam's OK". **Decided (Sam, 2026-12-12):** the trigger is now this stage's
targets, 31 rows per plain turn and 40 per action, home and ledger combined.

## Step 1: the baseline

### How it was counted

`src/lib/composition/rows-per-turn.test.ts` (new, test only) runs the real `AgentStore`,
`LedgerStore`, and `RollupStore` on Node's SQLite and records every statement, with its bindings and
transaction boundaries. It then replays the recording, statement by statement, inside a
SQLite-backed Durable Object in Miniflare. Miniflare runs workerd, the same runtime as
`wrangler dev`. Each replayed cursor's `rowsWritten` is what the platform reports. Each phase is
replayed as one Durable Object event, as one RPC is in production.

Node's own change count is not used. It counts one row per changed table row. Durable Objects also
count every index entry, and the meters read the platform's count.

The replay agrees with stage 6's preview measurement. Stage 6's meter read 41 home rows for a forum
turn, and the replay reads 42. The difference is one row the meter estimated rather than counted:
`post` adds `+1` for the `turn` outbox row it is about to write, and that insert writes 2 (the row
and its primary-key index). The same `−1` explains stage 6's 39 for a turn that waits (40 here) and
its 28 for a granted action (29 here). The ledger's 12 for a first thought and 10 for later ones
match exactly.

### An owner chat turn that creates a forum

The turn is "Create a forum called Allotment Swap", after one earlier turn the same day. Rows are
the platform's `rowsWritten`.

| Phase                  | Statement                                             | Rows | Why it is written                                                                                | Stage 9                                            |
| ---------------------- | ----------------------------------------------------- | ---: | ------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| `post`                 | `INSERT receipt` (the message's `post`)               |    3 | Row, primary-key index, trail index `(occurred_at, id)`                                          | Keep. `receipt` cannot be rebuilt (see Decision 2) |
|                        | `INSERT item` (the message)                           |    7 | Row, `id` index, `(external_id, author)`, `(author, n)`, `(locale, n)`, chat `seq`, one FTS5 row | 6: the redelivery key becomes the id               |
|                        | `UPSERT entity` (author)                              |    1 | `last_seen` and `items` counters, every time                                                     | 0: first sight only                                |
|                        | `UPSERT entity` (locale)                              |    1 | The same, for the chat locale                                                                    | 0: first sight only                                |
|                        | `INSERT outbox` (`turn`)                              |    2 | Row and primary-key index, so the alarm hands the message on                                     | 0: chat turns by watermark                         |
| alarm                  | `UPDATE item` (`thinking`, new `seq`)                 |    2 | Row and the chat `seq` index entry, so a polling client sees `thinking`                          | Keep. It also becomes the durable "handed on" mark |
|                        | `DELETE outbox`                                       |    1 | The turn has been handed on                                                                      | 0                                                  |
| `turnContext`          | (reads only)                                          |    0 |                                                                                                  |                                                    |
| `propose`              | `INSERT action`                                       |    3 | Row, primary-key index, the one-action-per-message index                                         | Keep. `action` cannot be rebuilt                   |
| `complete`             | `INSERT receipt` (completion)                         |    4 | Row, primary key, trail, `cause_id` index                                                        | Keep                                               |
|                        | `UPDATE action`                                       |    2 | Row, and the known-destination index once `completed`                                            | Keep                                               |
|                        | `UPDATE item` (message `answered`, new `seq`)         |    2 | Row and chat `seq` index                                                                         | Keep                                               |
|                        | `INSERT receipt` (the reply's `post`)                 |    4 | Row, primary key, trail, `cause_id` index                                                        | Keep                                               |
|                        | `INSERT item` (the reply)                             |    8 | As the message, plus the `cause_id` index; its `(external_id, author)` entry is for a NULL       | 7                                                  |
|                        | `UPSERT entity` (agent, locale)                       |    2 | Counters                                                                                         | 0                                                  |
| **Home**               |                                                       |   42 |                                                                                                  | **33**                                             |
| `reserve`              | `INSERT reservation`                                  |    2 | Row and primary-key index                                                                        | 1: `WITHOUT ROWID`                                 |
| `settle`               | `INSERT usage`                                        |    3 | Row, primary key, `(at, id)` for the usage view                                                  | 2: `WITHOUT ROWID`                                 |
|                        | `UPSERT daily_total`                                  |    1 | The budget's running total (2 on the day's first call)                                           | Keep (see the ledger note)                         |
|                        | `UPDATE owner SET seq`                                |    1 | Orders the reports to the rollup                                                                 | Keep                                               |
|                        | `UPSERT pending_report`                               |    2 | Marks the day for the rollup                                                                     | 1: `WITHOUT ROWID`                                 |
|                        | `DELETE reservation`                                  |    1 | The hold becomes usage                                                                           | Keep                                               |
| **Ledger**             |                                                       |   10 | 12 for a ledger's first thought ever (the `owner` row, and the day's first `daily_total`)        | **7** (9 for the first)                            |
| **Combined (metered)** |                                                       |   52 |                                                                                                  | **40**                                             |
| ledger alarm           | `DELETE pending_report`                               |    1 | The rollup has the day                                                                           | Keep                                               |
| rollup `report`        | `agent_day`, `DELETE` + `INSERT daily_total`, `agent` |    5 | 7 for the organisation's first report                                                            | 3: upsert in place                                 |
| `setAlarm`             | home (on `post`), ledger (on `settle`)                |    2 | Billed as a row each on SQLite-backed objects; not SQL, so not in any cursor                     | Keep                                               |
| **Not metered**        |                                                       |    8 |                                                                                                  | **6**                                              |

### A plain chat turn

"Hello, what can you do?", answered with no action. `post` 14 and the alarm 3 as above, then
`settle` 16: the message's status (2), the reply's receipt (4), the reply (8), and two entity
upserts (2). **Home 33, ledger 10 (12 for the first ever), 43 combined.** Stage 9: home 24 (post 9,
alarm 2, settle 13), ledger 7, **31 combined**.

### Other paths

| Path                                             | Home rows | Stage 9 | Note                                                                   |
| ------------------------------------------------ | --------: | ------: | ---------------------------------------------------------------------- |
| A turn that ends waiting for approval            |        40 |      31 | `propose` writes the action, the approval (4), the settle, and a reply |
| The grant, its hand-on, and the completed action |        29 |      26 | The grant keeps its `action` outbox row                                |
| A short email arriving                           |        14 |      10 | Receipt 3, item 6, two `sent-to` edge rows, three entity upserts       |
| A 5 KB email arriving                            |        14 |      10 | The same 14: see "What the cursor cannot see"                          |
| The same email redelivered                       |         0 |       0 | Found by its key before anything is written                            |

### Bytes

Over 100 plain turns after ten warm-up turns, the home grew by about **1.6 KB per turn** and the
ledger by about 0.4 KB (`databaseSize`, whole 4 KB pages, averaged). At 20 turns a day that is about
1 MB a month for a home, a tenth of the 10 MB trigger. Mail bodies are bigger, so stage 7's mail
turns are where growth needs watching.

### What the cursor cannot see

- **FTS5's own writes.** A 5 KB email counts the same 14 rows as a short one. The full-text trigger's
  insert counts as one row, and FTS5 writes its index segments when the transaction commits, which
  no cursor reports. So neither the meters nor this test can see full-text write amplification, and
  Neon's "40 `rowsWritten` per long email" trigger can never fire from them. Whether the platform
  bills those segment writes is a question for the weekly reconciliation against GraphQL billing
  (Neon §6.4). Stage 9 records the question and does not change full-text search.
- **Alarms.** Each `setAlarm` is billed as a row. The home sets one per post that finds none set,
  and the ledger one per settle.
- **The rollup.** Its writes happen on the ledger's alarm, outside the turn's meter.

## Step 2: decisions

### 1. The old stage 5 cuts: yes, all three

- **Item id as the redelivery key.** Yes. An item that arrives with a sender's id (a chat
  `clientId`, an email `Message-ID`, a webhook's delivery id) gets an id derived from
  `(author, externalId)`: 26 Crockford base32 characters from SHA-256, the same shape as every other
  id. The item's own unique `id` index then is the redelivery check, and `item_external_idx` goes.
  It saves 1 row on every owner message and every arrival, and 1 on every reply (its entry was for a
  NULL). Items stored before the migration keep their ids. A partial index over exactly those rows
  keeps their redelivery check, so a retry of a message sent just before the deploy is still found.
- **Chat turns by watermark.** Yes, and the watermark is not a row. The message's own move to
  `thinking`, which is already written so a polling client sees it, becomes the durable mark that it
  was handed on. The alarm hands on every turn-starting chat message newer than its position,
  oldest first. It sends to the Queue first and marks `thinking` second. A crash between the two
  sends the message again, which the consumer already tolerates. A crash before the send leaves
  the message `delivered`, so the next alarm sends it. The position lives in memory. After a cold
  start the alarm reads back from the newest item to the newest message that is no longer
  `delivered`. It saves 3 rows per turn: the outbox insert (2) and its delete (1). The outbox stays
  for `listing` and `action` items.
- **Entities on first sight only.** Yes. An entity is inserted the first time a key is seen, and
  written again only when it gains a label it did not have, or its label changes. `lastSeen` and
  `items` are computed when an item's view is read, from the indexes the item table already has. A
  view reads a handful of entities, and a row read costs a thousandth of a row written. It saves 2
  rows per chat item and 2–3 per arrival once the keys are known.

### 2. Fold the arrival receipt into the item: no

Close the decision as **no**. Three findings decide it:

1. **The tables cannot be rebuilt.** `receipt(id)` is referenced by `item`, `action`, `approval`,
   `mail_address`, and by `receipt.cause_id` itself. Durable Object SQLite enforces foreign keys and
   will not turn them off. Rebuilding a parent table in place fails even with
   `PRAGMA defer_foreign_keys = ON`: the object is reset and rolled back (checked in Miniflare during
   this stage). Folding would mean rebuilding five tables, including `item` with its full-text
   content table, in every home.
2. **The saving is about one row.** A folded receipt still has to be found by its id (actions,
   approvals, and replies cite it) and listed in trail order. That needs two new index entries on
   `item`, against the three rows the receipt costs now.
3. It changes `model.md` ("Item has Receipt") for that one row.

The same first finding rules out giving `receipt` or `action` a different primary key, or making
them `WITHOUT ROWID`. Their shape is fixed for good, and `scale.md` should say so (workstream C).

### 3. Fold `ThinkingLedger` into `AgentHome`: no, not now

The fold saves **no rows**. The ledger's rows are its reservations, its usage, and its totals, and
they cost the same in either object. The diet happens inside those tables (decision 6). What the fold
would save is three Durable Object requests per turn ($0.45 per million turns) and a second cold
start. What it would cost:

- **A cross-object data migration.** Every ledger's settings, sealed key, usage, and totals would
  have to move into its home. A home would pull them from its ledger the first time it woke after the
  deploy. Ledgers cannot be enumerated, so the `ThinkingLedger` class could never be safely deleted.
  The choice is between carrying both classes for ever and dropping the history of every ledger that
  never woke.
- **A deploy-config change** (`deleted_classes` for `ThinkingLedger`) at the end of it.
- **The module boundary.** The budget's atomic check and its sealed key would live in the agents
  module's object, behind a port into `thinking`.

The three rules the brief names do not decide it either way:

- **No model call inside a Durable Object.** Unaffected. `reserve` and `settle` are millisecond
  transactions in either object, and the model call stays in the consumer.
- **Budget reservations.** Unaffected. Both objects are single-threaded, so "check and reserve" is
  atomic in either one.
- **The sealed key.** It would sit in the home beside the webhook secret, which is held there in the
  clear today. That is acceptable, but not a reason to move it.

**Revisit** when stage 8's first-token latency shows the ledger's cold start, or when per-turn RPCs
(consumer to home to ledger) need to become one call.

### 4. `ThinkingRollup` to Analytics Engine: yes as the direction; not in stage 9

Retire the old organisation-shards stage. When one organisation's rollup becomes a hotspot, the fix
is to report usage to Analytics Engine and drop the writer, not to shard the writer. Record that in
`scale.md`'s ceiling row.

Do not switch in stage 9, for three reasons:

- **A secret is needed.** Reading Analytics Engine needs its SQL API, and that needs an account API
  token as a new secret.
- **The overview would change.** Points can be sampled at volume and are queryable after a lag, so
  the overview would become approximate and slower than "within seconds", which `thinking.e2e.ts`
  asserts today.
- **E2E cannot run it.** Local runs have no Analytics Engine SQL API.

With the cap at five agents per organisation, the rollup is nowhere near 1,000 requests a second.
Stage 9 makes its write path cheaper instead: a report upserts each total in place instead of
deleting and re-inserting the day, and the ledger's `pending_report` costs 1 row instead of 2. The
rollup needs no migration for that. **Switch** when the agent cap rises past about 1,000 per
organisation, or a rollup passes 200 reports a second (Neon §6.3).

### 5. Seal older history to R2 (Option A): defer

The measurements do not justify it. A home grows about 1.6 KB per chat turn, so about 1 MB a month
at 20 turns a day, against a 10 MB-a-month trigger. Storage at that size costs about 1% of the same
home's row writes ($0.20 per GB-month against about 18,000 rows a month at $1 per million). Sealing
would also add writes, because every archived row and index entry deleted from the home is a billed
row. It would trade cheap bytes for expensive rows. It also needs an R2 bucket and binding.

**Keep the trigger.** The `interaction` point already carries `homeBytes`, so a weekly Analytics
Engine query of p95 growth per agent per month will show when a home passes 10 MB a month. Stage 7's
mail is the likely cause.

### 6. Targets

Counted by `rows-per-turn.test.ts`, and on preview by the same `meter` line as stage 6.

| Turn                                           | Baseline: home + ledger = combined | Target: home + ledger = combined | Change |
| ---------------------------------------------- | ---------------------------------: | -------------------------------: | -----: |
| Plain chat turn                                |                   33 + 10 = **43** |                  24 + 7 = **31** |   −28% |
| Chat turn that creates a forum (or posts)      |                   42 + 10 = **52** |                  33 + 7 = **40** |   −23% |
| Turn that ends waiting for approval            |                   40 + 10 = **50** |                  31 + 7 = **38** |   −24% |
| Granted action (no model call)                 |                                 29 |                               26 |   −10% |
| First thought in a new ledger (ledger only)    |                                 12 |                                9 |   −25% |
| Email arriving (home only, keys already known) |                                 14 |                               10 |   −29% |
| Not metered, per turn (rollup, alarms)         |                                  8 |                                6 |   −25% |

Counting every billed row of a forum turn (the metered rows, the alarms, and the rollup), the ledger
and rollup fall from 17 of 60 (28%) to 12 of 46 (26%). That is still just over Neon's 25% line, and
the rest is the rollup, whose way out is decision 4.

At the history-cost note's scale (9 billion completed chats a month), 12 fewer rows per plain turn
is about **$108,000 a month** in row writes.

**Against the 15-row trigger.** It was set before any turn existed. A turn now writes two items,
each indexed for the chat feed, search, and the graph (6–7 rows each); three receipts (3–4 each); an
action (5 over its life); and two status moves the chat feed shows (2 each). About 30 rows is the
floor for that record. Recommendation: make this stage's targets the new trigger. Re-open the diet
when a plain turn passes 31 or an action passes 40. **Sam accepted this on 2026-12-12**; `NEXT.md`
and `scale.md` (rule 15) carry the new trigger. The four ways below the floor all store less, and
are listed under "Needs Sam's OK".

## Scope

| #   | Cut                                    | Where                   | Saves per forum turn | How                                                                                                                                          |
| --- | -------------------------------------- | ----------------------- | -------------------: | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Item id is the redelivery key          | home                    |                    2 | Derived ids for items with a sender's id; drop `item_external_idx`; a partial index keeps pre-migration items' redelivery check              |
| 2   | Chat turns by watermark                | home                    |                    3 | No `turn` outbox row; send, then mark `thinking`; in-memory position recovered from the item table after a cold start                        |
| 3   | Entities on first sight                | home                    |                    4 | Insert once; rewrite only for a new or changed label; compute `lastSeen` and `items` on read                                                 |
| 4   | Ledger tables `WITHOUT ROWID`          | ledger                  |                    3 | `reservation`, `usage`, `pending_report` rebuilt once (no ledger table is a foreign-key parent); `daily_total` stays (ledger note)           |
| 5   | Rollup upserts in place                | rollup                  |      2 (not metered) | A report upserts each `(day, agent, model, task)` row instead of deleting the day and re-inserting it; no migration                          |
| 6   | Exact meters                           | home                    |                    0 | The post's rows and the alarm's rows reach the turn's meter from the home's memory, counted, not estimated                                   |
| 6b  | Upkeep metered                         | ledger                  |                    0 | A `report` point per ledger alarm run: its `pending_report` cleanup, the rollup's rows, and its `setAlarm` calls. Not added to `interaction` |
| 7   | Baseline and after-numbers in one test | composition (test only) |                    — | `rows-per-turn.test.ts`; its expectations move to the targets as the cuts land                                                               |

Nothing changes in routes, the API, the UI, the Queue message's shape, the consumer, the
`interaction` and `security` points' shape, D1, or any wrangler config. The one addition is the
ledger's `report` stream (cut 6b), and `ThinkingRollup.report` answering what it wrote.

## Design notes

**Derived item ids.** `itemIdOf(author, externalId)` lives in `domain/item.ts`. It returns 26
characters from the SHA-256 of `author`, a NUL, and `externalId`. Distinct senders cannot collide,
because the author is inside the hash. `post`, `arrive`, and `arrivedAs` compute it before their
transaction (hashing is async), then do one point read by id. Item ids no longer sort by time.
Nothing sorts items by id: the feed sorts by `seq` and the inbox by `n`. Receipt and action ids stay
time-ordered. Agent replies have no sender's id and keep fresh ids.

**Pre-migration items.** Home migration 8 records `legacy_items_through` (the highest `n` at
migration time) in `meta`. It then creates
`item_legacy_external_idx ON item (external_id, author) WHERE external_id IS NOT NULL AND n <= <that n>`,
and drops `item_external_idx`. A lookup that misses by derived id, in a home whose
`legacy_items_through` is above 0, reads the legacy index once, with the bound written into the query
as a literal so the planner can use the partial index. A home born after stage 9 has the bound 0 and
never reads it. The migration needs one step that runs code, not just SQL, because the bound is a
literal. `AgentStore.migrate` gains that one kind of step.

**The turn watermark.** In `deliverOutbox`, the outbox is drained first: listings, actions, and any
`turn` rows written before the migration. Then the turn pass runs. It reads chat items past the
in-memory position, oldest first, and takes those not written by the agent whose status is
`delivered`. For each one it sends to `Turns` and then runs `markThinking`. Stage 7 extends the same
pass to `instruction` arrivals.

A message can only be `delivered` until it has been sent, so after a cold start the position is
found by reading back by `n` to the newest such chat item that is no longer `delivered`. That is
usually one or two rows. The constructor arms the alarm when the newest turn-starting chat item is
still `delivered`, as it does today for a non-empty outbox. Under `bun run dev` the placeholder
answers inside `begin`, and the message settles straight from `delivered`.

**Meters stay exact.** `post` records the rows it wrote in the store's memory, keyed by message id,
and the turn message carries them as `homeRows`, as now. The alarm's rows (`markThinking`) are held
the same way, and the first `turnContext` for that message reports them in its meter, which is 0
today. If the object is evicted between post and alarm (milliseconds), those rows are missing from
that one point, and only from the meter. The `turn` outbox estimate, the reason stage 6 read 41
where 42 were written, goes away.

**Entities on read.** `insertItem` writes
`INSERT … ON CONFLICT (key) DO UPDATE SET label = excluded.label WHERE excluded.label IS NOT NULL AND excluded.label IS NOT label`.
That writes 0 rows for a known key with the same label, which was checked in Miniflare. `item()`
computes each entity's `lastSeen` and `items` from `item_author_idx`, `item_locale_idx`, and
`edge_to_idx`, counting each item once, as the upsert's per-item map does today. The
`last_seen` and `items` columns stay in the table, unwritten (see `models.md`).

**Ledger.** Ledger migration 5 rebuilds `reservation`, `usage`, and `pending_report` as `WITHOUT ROWID`
tables with the same primary keys, and copies their rows. `usage` keeps `usage_at_id_idx`.
`daily_total` stays a rowid table. Its steady-state write is an in-place update (1 row either way).
Only a day's first call would save a row, and stage 6's `prune` deletes it by `rowid`, so leaving it
alone keeps a code rollback working (`models.md`, "Rolling back"). Everything else is unchanged:
routing, the stale-settings check, live reservations against the cap, and settle by reservation
id.

**Upkeep metered (deviation, workstream B).** The rows a turn causes after it ends were invisible
to every meter: the ledger alarm's `DELETE pending_report`, the rollup's report, and the ledger's
`setAlarm` calls. Each ledger alarm run that has something to report now writes one `report` point
to the same `address_meters` dataset (`ledger-reports.ts`; `index1` the agent id; blobs `report`
and `reported` or `failed`; doubles: ledger rows, rollup rows, alarms set, days taken, days stale,
days failed, rollup bytes). `ThinkingRollup.report` answers `{ taken, meter }` instead of a bare
boolean so the ledger can count the rollup's rows; the ledger never read the answer before. The
`interaction` point is unchanged, so its numbers still compare with stage 6. Alarm calls are counted
in the ledger's memory, so an eviction between `settle` and the alarm loses that count from the
meter, as the home's post rows can be. The home's own `setAlarm` (one per post that finds none
set) is workstream A's object and is not metered by this change.

**One model call per turn, sent twice (fix, workstream C).** The proof found that a crash between
the Queue send and the `thinking` mark (sent again on the next wake), or between the mark and a
pre-migration `turn` row's delete, gives the consumer two deliveries of one turn. Consumed one after
the other, the second found the message settled. Consumed together, both read the context before
either proposed, so the model was called twice; `propose` still allowed one action and one forum.
`turnContext` now takes the Queue attempt (`TurnHomes.turnContext(agentId, messageId, attempt?)`,
and the `AgentHome` RPC). The home keeps, in memory, which attempt is running each message's turn
(at most 256 entries), and a delivery at the same or an earlier attempt gets `null` and is
acknowledged. The Queue's retry of a delivery that died is a later attempt, and runs. No row is
written. After an eviction the claim is gone and a duplicate falls back to stage 6's guard at
`propose`. Proved in `composition/turns.test.ts` ("a turn handed on twice by the watermark"), on the
real `AgentStore`.

**Rollup.** No migration. A report upserts each `(day, agent_id, model, task)` row in place: 1 row
for a known row, where delete and re-insert cost 3. That equals "replace the day", because a day's
totals only ever gain rows and grow. The stale check by `seq` is unchanged.

## Schema

```text
home migration 8     item: DROP INDEX item_external_idx;
                     CREATE UNIQUE INDEX item_legacy_external_idx ON item (external_id, author)
                       WHERE external_id IS NOT NULL AND n <= <highest n at migration>;
                     meta: legacy_items_through = <that n>
                     (no table rebuilt; entity's last_seen and items stop being written)
ledger migration 5   reservation, usage, pending_report rebuilt WITHOUT ROWID, rows copied;
                     usage_at_id_idx recreated
rollup               no migration; a report upserts in place
D1, KV, Queues, R2   no change
wrangler             no change
```

Shapes, SQL, and migration safety are in [`models.md`](models.md).

## Build order (test-first)

1. **Pin the baseline (done in these docs).** `rows-per-turn.test.ts` passes on the baseline numbers
   above. Each cut below changes its expectations in the same commit, and the test is how the cut is
   shown to save what it claims.
2. **Home, in one sequence (workstream A).**
   1. Migration 8 and the code-step support in `migrate`. Test it against homes built at migrations
      5 and 7 that hold messages, mail, an action, and an approval.
   2. Derived ids, with redelivery tests for new items, pre-migration items, and conflicts.
   3. Entities on first sight, with `item()` views compared with the old counters on the same data.
   4. The turn watermark: send-then-mark, cold-start recovery, failed sends, legacy outbox rows, the
      dev placeholder.
   5. Meters exact.
3. **Ledger and rollup (workstream B), alongside A.** Ledger migration 5 with a copied-data test from
   a version 4 ledger (and version 3, production's), then the rollup's upserts. The budget, stale-settings, and idempotent-settle tests stay unchanged and must pass.
4. **Proof (workstream C).** Unit tests, `bun run lint`, `architecture:check`, svelte-check, and the
   full E2E run. Then the browser check on preview and the measurement table below.

## Workstreams

The home's cuts all land in `agent-store.ts`, a 2,300-line file. `insertItem`, `post`, `arrive`,
`byExternalId`, `pending`, and `migrate` are each touched by two or three of the cuts. **The home
is one sequential builder.** Splitting it would mean two agents editing the same functions. The
ledger and rollup are another module with no shared files, so they run in parallel with it. Proof
comes last.

| Workstream                    | Owns                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Depends on                                                                                       | Runs in parallel with                        |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------- |
| **A. The home (one builder)** | `src/lib/modules/agents/adapters/cloudflare/agent-store.ts`, `inbox-schema.ts`, `deliver-outbox.ts`, `agent-home.do.ts`, and their tests (`agent-store.test.ts`, `inbox-store.test.ts`, `action-store.test.ts`, a new `home-migration.test.ts`); `src/lib/modules/agents/domain/item.ts` and `item.test.ts` (`itemIdOf`); `docs/project/behaviour/agents/inbox.md` (only if it describes the outbox or entity counters)                                                | Nothing                                                                                          | B                                            |
| **B. Ledger and rollup**      | `src/lib/modules/thinking/adapters/cloudflare/ledger-store.ts`, `rollup-store.ts`, `thinking-ledger.do.ts` (only if the alarm needs it), `sql.ts` (only if `migrate` needs it), and their tests                                                                                                                                                                                                                                                                        | Nothing                                                                                          | A                                            |
| **C. Proof and measurement**  | `src/lib/composition/rows-per-turn.test.ts` (expectations); `tests/e2e/**` (run, and change only if a regression needs a new assertion); this plan's measurement table; `features/agents/NEXT.md` (status, row 9, the decisions table, the trigger); `docs/architecture/scale.md` (the rollup ceiling, the parent-table rule, FTS5's uncounted writes); `features/agents/stage7/handover.md` (the "Starting a turn" seam is now the watermark pass, not an outbox row) | A and B merged. The doc changes can be drafted alongside them, but land after the numbers are in | Drafting: with A and B. Running: alone, last |

Rules that keep them apart:

- **Contracts do not move.** No port, RPC, Queue message, or meter shape changes. If one has to, the
  owner changes `models.md` in the same commit and says so.
- **Each module's migrations belong to its workstream.** A owns home migration 8. B owns ledger
  migration 5. The rollup has none, and there is no D1 migration, so nothing is numbered at merge.
- **`rows-per-turn.test.ts` belongs to C.** A and B may run it while building. They report their
  numbers to C rather than editing its expectations, so the two workstreams never conflict in that
  file.

## Needs Sam's OK

Nothing in stage 9's build needs it: no binding, class, or bucket changes, no destructive migration,
and no stored history dropped. Each item below would need Sam's OK. Items 1–4 are not part of this
stage; item 5 is a plan change recommended now.

1. **Folding `ThinkingLedger` into `AgentHome`.** It means moving every ledger's settings, sealed key,
   usage, and totals into its home across objects. It ends with a `deleted_classes` migration in
   wrangler for `ThinkingLedger`, or with the history of ledgers that never woke dropped. Not
   recommended now (decision 3).
2. **Retiring `ThinkingRollup` for Analytics Engine.** It needs a new secret (an account API token
   for the Analytics Engine SQL API), and later a `deleted_classes` migration for `ThinkingRollup`.
   Recommended as the direction, when the agent cap rises (decision 4).
3. **Sealing older history to R2.** It needs a new R2 bucket and binding, and it deletes archived rows
   from homes. Not recommended until a home grows 10 MB a month (decision 5).
4. **Going below the floor by storing less.** Each of these drops a record a turn keeps today:
   - Stop writing the `thinking` status once stage 8 pushes it live: −2 per turn, less the 1-row mark
     the turn watermark would then need of its own.
   - Stop indexing the agent's own replies for search and by author and locale: −3 per reply.
   - Let a reply share its action's completion receipt: −4 per action.
   - Move full-text and graph indexing to an asynchronous projection (Option A): −3 per item here,
     with rows written elsewhere.
5. **Moving the trigger.** Replace "15 rows per turn" in `NEXT.md` with this stage's targets (31 per
   plain turn, 40 per action), as recommended in decision 6. **Decided by Sam, 2026-12-12**, and
   done in `NEXT.md`, `scale.md`, and `stage7/handover.md`.

## Measurements (filled in after the build)

Measured two ways, as in the baseline: `rows-per-turn.test.ts`, and the `meter` lines on preview
(`bun run preview:e2e`, 2026-12-12), in the browser, as stage 6 did. Scout was born with no key in
a new organisation, so the fake model answered on `plan` as Claude Haiku 5.5. "Create a forum called
Allotment Swap" was Scout's first message and first thought, then "What can you do?", then "Create
a public forum called Seed Library", granted by the admin.

```text
meter {"stream":"interaction","phase":"action","outcome":"completed","tool":"create_forum",
  "model":"anthropic/claude-haiku-5.5","queueAttempt":1,"homeRowsWritten":36,"ledgerRowsWritten":9,
  "homeBytes":172032,"homeBytesDelta":0,"ledgerBytes":49152,"modelAttempts":1,
  "ownerPaidMicroUsd":0,"platformPaidMicroUsd":47.25,"latencyMs":64}
meter {"stream":"report","outcome":"reported","days":1,"stale":0,"failed":0,
  "ledgerRowsWritten":1,"rollupRowsWritten":7,"rollupBytes":45056,"alarmsSet":1}
meter {"stream":"interaction","phase":"turn","outcome":"answered","homeRowsWritten":24,
  "ledgerRowsWritten":7,"platformPaidMicroUsd":32.95, …}
meter {"stream":"report","ledgerRowsWritten":1,"rollupRowsWritten":3,"alarmsSet":1, …}
meter {"stream":"interaction","phase":"turn","outcome":"approval","refusal":"public",
  "homeRowsWritten":31,"ledgerRowsWritten":7, …}
meter {"stream":"interaction","phase":"action","outcome":"completed","model":null,
  "homeRowsWritten":25,"ledgerRowsWritten":0,"platformPaidMicroUsd":26.65, …}
```

| Measure                                       | Stage 6 (meter) | Baseline (replay) | Target | After (replay) | After (meter) |
| --------------------------------------------- | --------------: | ----------------: | -----: | -------------: | ------------: |
| Home rows, forum turn                         |          41 (a) |                42 |     33 |             33 |        36 (a) |
| Ledger rows, the ledger's first thought       |              12 |                12 |      9 |              9 |             9 |
| Ledger rows, later thought                    |              10 |                10 |      7 |              7 |             7 |
| Home rows, plain turn                         |               — |                33 |     24 |             24 |            24 |
| Home rows, turn waiting for approval          |              39 |                40 |     31 |             31 |            31 |
| Home rows, granted action                     |              28 |                29 |     26 |             26 |        25 (b) |
| Home rows, email arrival                      |               — |                14 |     10 |     10 (c), 12 |             — |
| Rollup and alarm rows per turn (not metered)  |               — |                 8 |      6 |      4 + 2 (d) |     5 + 1 (d) |
| Home bytes per plain turn                     |               — |            ~1,640 |   same |          1,556 |  172,032, Δ 0 |
| Ledger bytes per plain turn                   |               — |              ~370 |      — |            287 |  49,152 total |
| Home bytes per forum action                   |               — |                 — |      — |          2,703 |             — |
| Estimated platform-paid per forum turn (µUSD) |           55.25 |                 — |  44.25 |      42.25 (e) |     47.25 (e) |

- **(a)** A new agent's first message, as in stage 6. The first item a home stores also writes the
  owner's, the agent's, and the chat locale's entity rows on first sight (3 rows). The replay
  counts a forum turn after an earlier turn, where those keys are known: 33 + 3 = 36. A plain turn,
  whose keys were known, reads 24 on both, so **the meter equals the replay**. Combined, the forum
  turn is 40 (target 40) and a new agent's first forum turn 45 (stage 6: 53).
- **(b)** One row below what was written, for the reason stage 6 read 28 where the replay reads 29:
  the grant's outbox row is still estimated as 1 and writes 2 (`models.md`, "Meters"). The outbox is
  not written per turn, so it was left as it is.
- **(c)** 10 for mail whose sender and thread are known (the target's case), 12 for a sender's first
  mail, which writes its entity rows. A redelivered mail writes 0.
- **(d)** Replay: the ledger alarm's `DELETE pending_report` (1) and the rollup's upserts (3), plus
  the two `setAlarm` rows (home and ledger) it cannot count: 6, the target. On preview the `report`
  stream shows 1 ledger row, 3 rollup rows, and 1 `setAlarm` per later turn; the home's own
  `setAlarm` is not metered (open). The first report to a new organisation's rollup writes 7 rollup
  rows (its `owner` row and first totals), and a new agent in an existing rollup 6.
- **(e)** At stage 6's prices (rows at $1 per million, plus requests and the Queue message): a later
  forum turn's 40 rows give 42.25 µUSD, below the 44.25 target; a new agent's first forum turn's 45
  rows give 47.25 µUSD.

The same preview run also chatted with a stage 6 agent (`stage6-check`'s Scout, home at migration
7). Its whole history rendered unchanged after migration 8, and its next plain turn metered 24 home
and 7 ledger rows, with a derived message id.

## Out of scope

- Folding the ledger into the home, retiring the rollup, and sealing history to R2 (decisions 3–5).
- Any cut that stores less than a turn stores today (Needs Sam's OK, item 4).
- Rebuilding `receipt`, `item`, `action`, or `approval`, or changing their keys (foreign-key parents;
  decision 2). `outbox` and `approval` stay as they are, because they are not written per turn.
- Moving full-text search off the arrival path, and measuring FTS5's segment writes. Those wait for
  the GraphQL reconciliation.
- Adding `setAlarm` and rollup rows to the turn's `interaction` point. That point stays comparable
  with stage 6. Those rows are metered on their own `report` stream instead (see "Upkeep metered"
  below), and this test reports them too.
- Turns started by mail or webhooks (stage 7, which extends the watermark pass), and live chat
  (stage 8).
- The Option B replay against regional PostgreSQL. The history-cost note's condition for it is
  missing the unit-cost target by more than 2× after the diet, which is not yet measured.
- Deploying, and removing lazy adoption. Each needs Sam's OK, as before.
