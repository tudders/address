# Agents — stage 9 model diff

Global model: [`docs/project/model.md`](../../../../docs/project/model.md). **No change to the product
model.** "Item has Receipt (1:1)" stays as it is, because the arrival receipt is not folded into the
item (plan, decision 2). The changes are below the model: how an item's id is chosen, which rows and
index entries are written, and where the home remembers that a turn was handed on.

## Entities

| Entity          | Owner      | Store                                      | Before (stage 6)                                                                      | After (stage 9)                                                                                                             |
| --------------- | ---------- | ------------------------------------------ | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Item id         | `agents`   | Home `item.id`                             | Fresh, time-ordered (`monotonicIds`) for every item                                   | Derived from `(author, externalId)` when the item has a sender's id; fresh for the agent's replies. Same 26-character shape |
| Redelivery key  | `agents`   | Home `item`                                | `item_external_idx (external_id, author)`, unique, every item                         | The item's own `id` index; `item_legacy_external_idx` over items stored before migration 8 only                             |
| Entity          | `agents`   | Home `entity`                              | Upserted for every key on every item (`last_seen`, `items` counters)                  | Inserted on first sight; written again only for a new or changed label. `lastSeen` and `items` computed on read             |
| Turn hand-on    | `agents`   | Home `outbox` (`turn`), then `item.status` | A `turn` outbox row per message, deleted once sent                                    | No outbox row. The alarm's in-memory position, and the message's move to `thinking` after the send as the durable mark      |
| Turn meter rows | `agents`   | Home memory → Queue message `homeRows`     | The outbox payload's `rows`, which estimated the outbox insert as 1 row (it writes 2) | Counted rows held in the store's memory; the alarm's rows reported by the first `turnContext`                               |
| Reservation     | `thinking` | Ledger `reservation`                       | Rowid table with a text primary key (2 rows per insert)                               | `WITHOUT ROWID` (1 row)                                                                                                     |
| Usage record    | `thinking` | Ledger `usage`                             | Rowid table, text primary key, `(at, id)` index (3 rows)                              | `WITHOUT ROWID`, the same index (2 rows)                                                                                    |
| Pending report  | `thinking` | Ledger `pending_report`                    | Rowid table, text primary key (2 rows on insert)                                      | `WITHOUT ROWID` (1 row)                                                                                                     |
| Rollup day      | `thinking` | Rollup `daily_total`, `agent_day`, `agent` | A report deletes the agent's day and re-inserts each row                              | A report upserts each row in place. Schema unchanged                                                                        |

Receipts: none new, none removed. Coordination: unchanged. Every write path is still one
`transactionSync` in a single-threaded object.

## Rows per statement, before and after

From `rows-per-turn.test.ts` (Durable Object `rowsWritten`, replayed in Miniflare).

| Statement                                   | Before | After | Why                                                                       |
| ------------------------------------------- | -----: | ----: | ------------------------------------------------------------------------- |
| `INSERT item`, owner chat message           |      7 |     6 | No `(external_id, author)` entry                                          |
| `INSERT item`, agent reply                  |      8 |     7 | The same (its entry was for a NULL)                                       |
| `INSERT item`, email or webhook             |      6 |     5 | The same                                                                  |
| `UPSERT entity`, known key, same label      |      1 |     0 | `DO UPDATE … WHERE` the label is new or changed                           |
| `INSERT outbox` (`turn`)                    |      2 |     — | Not written                                                               |
| `DELETE outbox` (`turn`)                    |      1 |     — | Not written                                                               |
| `INSERT reservation`                        |      2 |     1 | `WITHOUT ROWID`                                                           |
| `INSERT usage`                              |      3 |     2 | `WITHOUT ROWID`; `(at, id)` kept for the usage view                       |
| `UPSERT pending_report`, new day            |      2 |     1 | `WITHOUT ROWID`                                                           |
| Rollup: `DELETE` + `INSERT daily_total` row |      3 |     1 | Upsert in place                                                           |
| Everything else                             |   same |  same | Receipts, actions, approvals, statuses, edges, `owner.seq`, `daily_total` |

## Home migration 8

The bound `<legacy>` is the highest `n` in `item` when the migration runs. It is written into the
index as a literal: a partial index's condition cannot hold a subquery or a parameter. So this
migration has one step that runs code, and `AgentStore.migrate` gains support for that one kind of
step. A home born after stage 9 has no items when it runs, so `<legacy>` is 0.

```sql
-- Step 1 (code): legacy = SELECT COALESCE(MAX(n), 0) FROM item
INSERT INTO meta (key, value) VALUES ('legacy_items_through', <legacy>)
  ON CONFLICT (key) DO UPDATE SET value = excluded.value;

-- Items stored before this migration keep their ids, so their redelivery key keeps an index.
-- Items stored after it are found by their derived id and never enter this index.
CREATE UNIQUE INDEX item_legacy_external_idx ON item (external_id, author)
  WHERE external_id IS NOT NULL AND n <= <legacy>;

DROP INDEX item_external_idx;
```

Nothing else in the home changes shape:

- **`entity`.** `last_seen` and `items` stay in the table and are no longer written. Dropping them
  would rebuild the table for no saving. `toEntity` stops reading them.
- **`outbox`.** It keeps its shape and its `listing` and `action` kinds. `turn` rows are still read,
  so one written before the migration is delivered once. No new ones are written.
- **`receipt`, `item`, `action`.** Unchanged. These tables are foreign-key parents and cannot be
  rebuilt (below).

## Ledger migration 5

The ledger's fifth migration. (The stage 5 handover calls the sealed-key migration "5". It is the
fourth entry in `ledger-store.ts`.) No ledger table is a foreign-key parent or child, so each one is
rebuilt in the same transaction: create, copy, drop, rename.

```sql
CREATE TABLE reservation_new (
	id TEXT PRIMARY KEY,
	organization_id TEXT NOT NULL,
	day TEXT NOT NULL,
	agent TEXT NOT NULL,
	task TEXT NOT NULL,
	model TEXT NOT NULL,
	host TEXT NOT NULL,
	cause_id TEXT,
	estimate INTEGER NOT NULL,
	created_at INTEGER NOT NULL
) WITHOUT ROWID;
INSERT INTO reservation_new SELECT id, organization_id, day, agent, task, model, host, cause_id,
	estimate, created_at FROM reservation;
DROP TABLE reservation;
ALTER TABLE reservation_new RENAME TO reservation;

CREATE TABLE usage_new (
	id TEXT PRIMARY KEY,
	organization_id TEXT NOT NULL,
	at INTEGER NOT NULL,
	day TEXT NOT NULL,
	agent TEXT NOT NULL,
	task TEXT NOT NULL,
	model TEXT NOT NULL,
	host TEXT NOT NULL,
	input_tokens INTEGER NOT NULL,
	output_tokens INTEGER NOT NULL,
	cached_input_tokens INTEGER NOT NULL,
	cache_write_tokens INTEGER NOT NULL,
	cost INTEGER NOT NULL,
	cost_source TEXT NOT NULL,
	latency_ms INTEGER NOT NULL,
	cause_id TEXT,
	outcome TEXT NOT NULL,
	refusal TEXT
) WITHOUT ROWID;
INSERT INTO usage_new SELECT id, organization_id, at, day, agent, task, model, host, input_tokens,
	output_tokens, cached_input_tokens, cache_write_tokens, cost, cost_source, latency_ms, cause_id,
	outcome, refusal FROM usage;
DROP TABLE usage;                                  -- drops usage_at_id_idx with it
ALTER TABLE usage_new RENAME TO usage;
CREATE INDEX usage_at_id_idx ON usage (at, id);

CREATE TABLE pending_report_new (
	day TEXT PRIMARY KEY,
	mark INTEGER NOT NULL
) WITHOUT ROWID;
INSERT INTO pending_report_new SELECT day, mark FROM pending_report;
DROP TABLE pending_report;
ALTER TABLE pending_report_new RENAME TO pending_report;
```

`daily_total` is left as it is. Its write per thought is an in-place update, which is 1 row whether
or not the table has a rowid. Only the day's first call would save a row. Stage 6's `prune` deletes
from it by `rowid`, so leaving it alone keeps a code rollback working.

A `WITHOUT ROWID` table refuses NULL in its primary key, where a rowid table allows it. Every key
here is written non-null by construction (UUIDs and ISO days), so the copy cannot fail on that. The
migration test asserts it anyway, on a ledger with live reservations, settled usage, and pending
days.

## Rollup

No migration. `report` becomes one upsert per row:

```sql
INSERT INTO daily_total (day, agent_id, model, task, calls, answered, failed, refused, input_tokens,
	output_tokens, cached_input_tokens, cost)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (day, agent_id, model, task) DO UPDATE SET
	calls = excluded.calls, answered = excluded.answered, failed = excluded.failed,
	refused = excluded.refused, input_tokens = excluded.input_tokens,
	output_tokens = excluded.output_tokens, cached_input_tokens = excluded.cached_input_tokens,
	cost = excluded.cost;
```

A report carries the agent's whole day, so these values replace the held ones; they are never added
to them. This equals stage 6's "delete the day, then insert it", because a day's `(model, task)` rows
are never removed from a ledger's report while the day is retained. `agent_day`, `agent`, the
`seq` check, and `prune` are unchanged.

## Queries that change

### Finding an item by its redelivery key (`post`, `arrive`, `arrivedAs`)

```text
id = await itemIdOf(author, externalId)                    -- before the transaction
row = SELECT … FROM item WHERE id = ?                      -- one point read
if no row and legacy_items_through > 0:
  row = SELECT … FROM item
        WHERE external_id = ? AND author = ? AND n <= <legacy literal>   -- the legacy partial index
```

`arrive` becomes `async`, because the derived id is hashed before its transaction, as `post` already
does. `AgentHome.arrive` already returns a promise over RPC, so no caller changes.

### Writing an entity (`insertItem`)

```sql
INSERT INTO entity (key, label, first_seen, last_seen, items) VALUES (?, ?, ?, ?, 1)
ON CONFLICT (key) DO UPDATE SET label = excluded.label
	WHERE excluded.label IS NOT NULL AND excluded.label IS NOT label;
```

A known key with the same label, or none, writes 0 rows (checked in Miniflare). A label that
changes is written, so the newest label is still the one shown, as with stage 6's
`COALESCE(excluded.label, label)`.

### Reading an entity (`item()`)

```sql
SELECT MAX(at) AS last_seen, COUNT(*) AS items FROM (
	SELECT n, received_at AS at FROM item WHERE author = :key            -- item_author_idx
	UNION
	SELECT n, received_at FROM item WHERE locale = :key                  -- item_locale_idx
	UNION
	SELECT i.n, i.received_at FROM edge e JOIN item i ON i.id = e.item_id
	 WHERE e.to_key = :key AND e.kind <> 'reply-to'                      -- edge_to_idx
);
```

`UNION` counts an item once, however many roles it names the key in, as the per-item label map does
today. It runs for each entity in one item's view (at most the author, the locale, and
`inboxRules.edgesMax` targets). It reads one index entry per item that names the key. A read costs a
thousandth of a write, and an item is viewed far less often than items arrive.

### Handing turns on (`deliverOutbox`)

```text
deliverOutbox:
  drain the outbox (listing, action, and pre-migration turn rows), as now
  turn pass:
    position = store.turnPosition ?? store.recoverTurnPosition()
    for row in SELECT n, id, author, status FROM item
               WHERE locale = 'chat:owner' AND n > position AND channel = 'chat'
               ORDER BY n LIMIT 50:                             -- item_locale_idx: mail is skipped
      if row.author is the agent or row.status != 'delivered': position = row.n; continue
      outcome = turns.begin(turn with homeRows = postRows[row.id] ?? 0)  -- a throw stops here
      if outcome: store.settle(row.id, outcome)                 -- the dev placeholder
      else: store.markThinking(row.id)                          -- the durable "handed on" mark
      position = row.n
    repeat until a page comes back short

recoverTurnPosition:
  read chat items by n descending (item_locale_idx), a page at a time, until the first one not
  written by the agent whose status is not 'delivered'; the position is its n (0 if there is none)
```

As built: both reads go through `item_locale_idx` (`locale = 'chat:owner'`), so a home full of mail
never walks its mail to find its chat. Every chat item has that locale (`chatDraft`, migration 4).
Stage 7's `instruction` arrivals have other locales, so the pass gains a second read for them.
A `turn` outbox row written before the migration is handed on with the `rows` its payload carries
(stage 6's estimate); its delete is not counted, as before. It is a one-off per home.

The constructor arms the alarm when the outbox is not empty or when the newest chat item not written
by the agent is still `delivered`. Each is one bounded read.

**Contract change (workstream C).** `TurnHomes.turnContext` and the `AgentHome.turnContext` RPC take
an optional Queue `attempt`. With it, the home records in memory which attempt is running the
message's turn, and answers `null` to a delivery at the same or an earlier attempt while one runs, so
a message the watermark sent twice is thought about once. The consumer passes `delivery.attempt`;
`giveUp` and the replay test pass none and are unchanged. No row is written, and the queue message
shape is unchanged.

## Domain types

| Type                                            | Source                                                                                                  |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `itemIdOf(author, externalId): Promise<string>` | `src/lib/modules/agents/domain/item.ts`: Web Crypto SHA-256, the first 130 bits as 26 base32 characters |
| `Entity` (`firstSeen`, `lastSeen`, `items`)     | Unchanged shape; `lastSeen` and `items` now computed                                                    |
| `TurnMessage`, `HomeMeter`, `InteractionPoint`  | Unchanged                                                                                               |
| `Reservation`, `UsageRecord`, `RollupReport`    | Unchanged                                                                                               |
| `RollupTaken` (`taken`, `meter`)                | `thinking/adapters/cloudflare/rollup-store.ts`: what `ThinkingRollup.report` answers (was `boolean`)    |
| `ReportPoint`                                   | `thinking/adapters/cloudflare/ledger-reports.ts`: the `report` meter stream, one per ledger alarm run   |

## Data-migration safety

### Each migration is all or nothing

`migrate()` runs each version's statements, and its `schema_version` write, in one
`transactionSync`. A failure leaves the object at the previous version, and it tries again on its
next wake. Home migration 8 rewrites no row. It creates one partial index over existing rows (a
one-off write of one entry per legacy item that has a sender's id) and drops another. Ledger
migration 5 copies each ledger's rows once. That is up to 35 days of usage, written twice (row and
index), plus live reservations and pending days.

### Parent tables can never be rebuilt

Durable Object SQLite enforces foreign keys, and `PRAGMA foreign_keys` cannot be turned off.
Rebuilding a table that other tables reference fails even under `PRAGMA defer_foreign_keys = ON`.
The usual sequence (create a copy, copy the rows, drop the original, rename the copy) leaves the
deferred-violation count raised, and the object is "reset and rolled back to its last known good
state". This was checked in Miniflare on 2026-12-12. Rebuilding a leaf table (no references in or
out), or a child table (references out only), works.

| Home table                                              | Referenced by                                                    | Rebuildable |
| ------------------------------------------------------- | ---------------------------------------------------------------- | ----------- |
| `receipt`                                               | `item`, `action`, `approval`, `mail_address`, `receipt.cause_id` | No          |
| `item`                                                  | `item.cause_id`, `action.message_id`                             | No          |
| `action`                                                | `approval.action_id`                                             | No          |
| `approval`, `mail_address`                              | nothing (children only)                                          | Yes         |
| `outbox`, `entity`, `edge`, `secret`, `profile`, `meta` | nothing                                                          | Yes         |
| Every ledger and rollup table                           | nothing                                                          | Yes         |

So the primary keys of `receipt`, `item`, and `action` are fixed for as long as homes exist. Their
cost can only change through their secondary indexes, which can be dropped and created freely. The
rule belongs in `scale.md` (workstream C): choose a parent table's key before the first deploy that
creates it.

### Production, and what the undeployed stages allow

Production holds one re-born agent (ADR 0007). Its home is at migration 5 at most, its ledger at 3,
and its rollup at 2. Stages 4–6 (home migrations 6–7, ledger migration 4, place migration 2) have
never run there. That allows four things:

1. **The first wake runs everything at once.** Production's home goes through migrations 6, 7, and
   8 in sequence, each in its own transaction, and its ledger through 4 and 5. So the migration tests
   start from versions 5 (home) and 3 (ledger) with real-shaped rows, not only from stage 6's
   versions.
2. **Rebuilds are cheap now.** Copying a ledger's rows costs rows in proportion to the ledger's
   history and to the number of ledgers that exist. Today that is one ledger with a few rows. After
   stage 7 brings mail turns to every agent, it is many. This is the moment for the `WITHOUT ROWID`
   rebuilds.
3. **No stage 6 turn is in flight in production,** so no `turn` outbox row from a Queue-era turn
   exists there. Stage 2's chat, which is deployed, does write `turn` rows for its placeholder, and
   one could be pending at the deploy. The outbox pass delivers it once, so nothing is lost.
4. **It does not allow editing migrations 6, 7, or ledger 4 in place.** Local, preview, and E2E
   objects already ran them. Append-only (`scale.md` rule 5) still holds.

### Rolling back

If stage 6 code is deployed again after stage 9's migrations have run:

- **A home at migration 8.** Stage 6's `migrate` finds nothing to do. Its `byExternalId` still finds
  every item, because `external_id` is still stored, but by a scan instead of an index.
- **Entity counters.** Stage 6 resumes incrementing the stale `last_seen` and `items` counters, so
  item views undercount until they are recomputed. The difference is cosmetic.
- **Turns in flight.** A message stage 9 stored and had not yet sent has no outbox row, so stage 6
  never sends it. The owner resends it.
- **A ledger at migration 5.** It works unchanged. Stage 6's ledger code uses `rowid` only on
  `daily_total`, which stage 9 leaves as it is.
- **The rollup.** Unchanged.

Rolling back is therefore safe, but not free: in-flight messages need resending. It needs Sam's OK
like any deploy.

### Unborn objects

Rule 11 is unchanged. `wake()` migrates only a born home or a written ledger, and migration 8's code
step runs only inside `migrate()`.

## Meters

`InteractionPoint` keeps its shape. `homeRowsWritten` becomes exact for chat turns: the post's rows
and the alarm's rows are counted in the home's memory and handed on, not estimated. An action that
runs after a grant still carries the grant's `+1` estimate for its outbox row, which writes 2 (the
outbox is not rebuilt; it is not written per turn). `setAlarm` rows and the rollup's rows stay out of
the meter, so stage 9's numbers compare directly with stage 6's. `rows-per-turn.test.ts` reports
them.

**The `report` stream (stage 9, workstream B).** The rows a turn's point cannot see are metered by
the ledger itself. Each ledger alarm run that sends reports writes one point:

| Column    | Value                                                                                |
| --------- | ------------------------------------------------------------------------------------ |
| `index1`  | Agent id                                                                             |
| `blob1`   | `report`                                                                             |
| `blob2`   | `reported`, or `failed` when any day did not reach the rollup (it stays pending)     |
| `double1` | Ledger rows: its `DELETE pending_report` per day the rollup took or ignored          |
| `double2` | Rollup rows: what each `report` wrote (`RollupStore.report`'s counted `rowsWritten`) |
| `double3` | `setAlarm` calls since the last point, this run's re-arm included (one row each)     |
| `double4` | Days the rollup took                                                                 |
| `double5` | Days the rollup ignored as stale                                                     |
| `double6` | Days that failed                                                                     |
| `double7` | The rollup's `databaseSize` after its last report                                    |

Outside production the point is also printed as a `meter` log line with `"stream":"report"`. Per
later plain turn the replay counts 1 ledger row and 3 rollup rows (7 for the first report to an
organisation's rollup), plus one ledger `setAlarm`.
