# Scan budget

A Durable Object is single-threaded. A statement that walks an agent's whole history stalls that
agent for as long as the walk takes, and an agent on a mission runs several turns a minute. So
every query a Durable Object runs must read a number of rows that does not grow with history: O(1)
or O(log n), never O(n). This is `scale.md` rule 1 ("nothing returns all of anything that can
grow") applied to rows read, not just rows returned.

`src/lib/composition/scan-guard.test.ts` proves it, or names each place it doesn't. Measured on
`feature/agents-and-places`, 2026-12-12, with agents stage 7 in progress.

## The rule

- **Plans.** A statement that touches a growing table must `SEARCH` it by an index, or walk an
  index (or the rowid) in order under a `LIMIT` with no sort. A bare `SCAN <table>`, or any walk
  with no `LIMIT` or behind `USE TEMP B-TREE FOR ORDER BY`, fails.
- **Rows read.** Each operation's rows read at 100 times the history may be at most twice its rows
  read at 1 times, plus 25 (`bounded` in the test). An O(n) read is 10 or 100 times larger and fails
  by a wide margin.
- **Write cost of a fix.** Every index entry is a billed row written. The row diet's trigger is 31
  rows per plain turn and 40 per action (`scale.md` rule 15), and a plain turn already writes 24 home
  and 7 ledger rows, 31 in all. An index on `item` costs at least 2 rows per plain turn (the owner's
  message and the reply), so it is never the first answer. Every fix below is a query rewrite that
  writes nothing, except one index on `approval` (+1 row per approval requested).

## Method

The harness is `rows-per-turn.test.ts`'s: every store runs on Node's SQLite with each statement
recorded (bindings and transaction boundaries included), and the recording is replayed statement
for statement inside a SQLite-backed Durable Object in Miniflare (workerd). There, before each
statement runs, the same statement with the same bindings runs under `EXPLAIN QUERY PLAN`; then it
runs, and its cursor's `rowsRead` is recorded. One measured operation is one replay request, as one
RPC is one Durable Object event in production.

**Seeding.** Each object's history is first written through its real write paths: a template of
about 1,000 history rows. The large sizes are that template followed by copies of it, made in SQL
from the template's own rows, each copy with its ids suffixed (`~k`) and its times shifted one
template-span later. So every copied row has exactly the columns, keys, index entries, triggers and
full-text entries its real write made, and the test checks that each table holds exactly
(copies + 1) times the template's rows. Six histories:

| History                | Template (real write paths)                                                                                                                                                                                                                  | Large size                                                                                                                                               |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AgentHome, mixed inbox | One event every 4 minutes: owner chat turns, forum actions (the public ones wait for an admin, who grants them), mail from 40 senders in threads of three, owner mail turns, an instruction hook and a content hook. 30 items per 20 events. | 100 times over 190 days                                                                                                                                  |
| AgentHome, mission     | One stranger mail before history, then an owner chat turn every 30 seconds (about 5,800 items a day) and no mail since.                                                                                                                      | 100 times over 17 days                                                                                                                                   |
| AgentHome, mailbox     | One chat turn before history, then stranger mail every 4 minutes and no chat since.                                                                                                                                                          | 100 times over 280 days                                                                                                                                  |
| ThinkingLedger         | 1,000 model calls (reserve and settle, two models, two tasks) over 30 days.                                                                                                                                                                  | 100 times as many calls over the same 30 days, and a year of older daily totals. Usage is kept 35 days, so a ledger grows by how often its agent thinks. |
| ThinkingRollup         | Five agents' reports for 200 days.                                                                                                                                                                                                           | 500 agents' (a rollup grows with its organisation's agents)                                                                                              |
| PlaceHome              | A forum of 40 threads and 1,000 posts, a third of them in one thread, half by an agent with an action id.                                                                                                                                    | 100 times (4,000 threads, 100,000 posts)                                                                                                                 |

Then every operation in the inventory below runs once on a fresh store over the same storage (so
the in-memory watermarks start cold, as after an eviction), at 1k and at the large size.

**Running it.**

- `bunx vitest run src/lib/composition/scan-guard.test.ts` runs 1k against 10k (about 16 s). It is
  in the default suite and in CI (`bun run test:unit`).
- `SCAN_GUARD=full` runs 1k against 100k (about 60 s). The numbers below are from it.
- `SCAN_GUARD_VERBOSE=1` prints every statement with its plan; `SCAN_GUARD_REPORT=1` prints the
  measured table.

**Known offenders** are a named list in the test (`knownOffenders`) with their measured rows at 1k,
10k and 100k. The guard holds each to its numbers (10% slack) and fails when one is fixed, so the
list stays exact; a new offender fails the suite. Each proposed fix below is measured too, as a
`fix:` operation on the same history, and the guard requires every fix to be bounded.

**Tiny tables.** A plan may scan these, because they never grow with history:

| Table                   | Why it is tiny                                                                            |
| ----------------------- | ----------------------------------------------------------------------------------------- |
| `meta`, `sqlite_master` | Schema version, two watermarks, and the schema: a fixed handful of rows.                  |
| `profile`, `place`      | One row.                                                                                  |
| `settings`, `owner`     | One row (`id = 1`).                                                                       |
| `outbox`                | Undelivered listings and granted actions, deleted once handed on.                         |
| `secret`                | The pre-stage-7 webhook secret, at most one row.                                          |
| `mail_address`, `hook`  | One row per address or hook an owner issued, keyset-paged. Grows with owner actions only. |
| `pending_report`        | Days changed since the ledger last reported, cleared a few seconds later.                 |
| `reservation`           | Model calls in flight, deleted on settle; an abandoned one is pruned after an hour.       |

A test fails if a plan touches a table that is in neither list.

**What rows read misses.** FTS5 reads its doclists from shadow tables through blob reads that no
cursor reports, as its writes aren't (rule 15). A search's rows read is the rows it returned and
joined, not the work it did. The FTS5 section measures that work by time instead.

## Verdicts

Twenty-one of 101 operations read more as history grows. In order of harm:

**Per turn** (several times a minute for an agent on a mission):

1. **A turn's model context walks the whole mailbox.** `turnContext`, and `settle` and `propose`,
   which re-read the turn's parts to decide taint (`turnParts`, `agent-store.ts:1873`). In a home
   whose recent items are mostly mail, the chat history read walks back through every item to find
   nine chat messages: 99,807 rows per turn at 100k, twice per turn.
2. **The alarm rereads every chat item since the last mail.** `arrivalsPending`
   (`agent-store.ts:1553`) selects `channel <> 'chat'` past the arrival watermark, and the watermark
   moves only on arrivals, so a mission agent's alarm reads every chat item since its last mail, on
   every turn: 5,761 rows a turn here, unbounded while the object stays warm.
3. **A cold start reads back a day of items** (`recoverArrivalPosition`, `agent-store.ts:1600`):
   5,806 rows for a mission agent. Once per cold start, not per turn.

**Per view** (an owner opening a page):

4. **The item view counts every item an entity ever touched** (`entitySeen`,
   `agent-store.ts:1311`): 174,449 rows for a chat message, 256,449 for a mail, 300,049 on the
   mission agent. This is the stage 9 trade of counters for counts.
5. **Search with a thread or sender filter walks every match** (`inbox`, `agent-store.ts:3012`):
   174,403 rows for a common word in one thread.
6. **A channel filter on a rare channel walks the whole inbox** (`agent-store.ts:3024`): 100,105
   rows for a channel with no items; 99,808 for `channel=chat` in a mailbox.
7. **The approvals list sorts every approval ever asked for** (`agent-store.ts:2480`): 12,903 rows,
   a full scan and a sort, for every page but the pending one.

**Retries and recovery** (rare, but each one stalls the object):

8. **A retried `complete`** finds the reply by joining `item` to `receipt` on a column `item` has no
   index for (`agent-store.ts:2284`): 123,421 rows.
9. **`birthRecord` and a retried `birth`** scan and sort every receipt to find the first
   (`agent-store.ts:898`, `:2521`): 108,727 rows. With no planner statistics, SQLite prefers a full
   scan and sort to walking `receipt_occurred_at_id_idx` with a filter.

**The organisation's rollup** (grows with agents, not with one agent's history):

10. **Every report prunes `agent_day` by day across all agents** (`rollup-store.ts:231`): its
    primary key starts with `agent_id`, so the prune walks the whole table: 100,007 rows a report.
11. **Every read returns every agent** (`rollup-store.ts:241`, `:252`): 16,001 rows for 500 agents
    over 30 days. Bounded by the five-agent cap today, and already a known ceiling in `scale.md`
    (the decided move to Analytics Engine).

Everything else is bounded: posting, arriving, the hook daily cap, settling, proposing and
completing actions, the change feed, the trail, inbox pages, plain search, the ledger, and the
place.

## Fixes

Each fix is measured on the same 100k history (the `fix:` operations), and none writes a row more
per turn unless it says so.

| #   | Fix                                                                                                                                                                                                                                                                                                                                                                                                          | Rows read at 100k                      | Rows written                                                                                                                                                                                      |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | In `turnParts`, read chat history by the chat locale: `WHERE locale = ? AND channel = 'chat' AND n < ? ORDER BY n DESC LIMIT ?` with `chatLocale`. Every chat item has that locale (`chatDraft`), so the result is the same, read from `item_locale_idx (locale, n)`.                                                                                                                                        | 99,807 → 6                             | None.                                                                                                                                                                                             |
| 2   | In `arrivalsPending`, select every item past the watermark (`WHERE n > ? ORDER BY n LIMIT ?`, with `channel`), and have `handOnArrivals` pass chat rows too. Each item is then read once, ever, by the arrival pass: about two rows a turn.                                                                                                                                                                  | 5,761 → about 2 (reasoned, not probed) | None.                                                                                                                                                                                             |
| 3   | Accept the cold start's day of reads for now: it is once per eviction, and a busy agent stays warm. If the meters show cold starts of busy agents, add `CREATE INDEX item_root_idx ON item (n) WHERE channel <> 'chat' AND status IS NOT NULL` and read recovery and the arrival pass from it (turn roots only).                                                                                             | 5,806 → a handful (not probed)         | The index: +1 row per turn-starting arrival. Owner mail goes from 31 to 32 rows, over the trigger, so re-open the row diet first. Instruction webhooks go from 28 to 29.                          |
| 4   | In `entitySeen`, read when a key was last seen from the newest entry of each index (`ORDER BY n DESC LIMIT 1` on `item_author_idx` and `item_locale_idx`; `MAX(created_at)` per edge kind), and count to 101 at most, shown as "100+". The edge part needs `edge_to_idx` extended to `(to_key, kind, created_at)` in a home migration.                                                                       | 174,449 → 406; 256,449 → 1,322         | None per item: the extended index replaces `edge_to_idx` with the same number of entries. The migration rebuilds it once per home, one write per edge. Without it, leave edges out of `lastSeen`. |
| 5   | When a search has a `locale` or `author` filter, drive the query from that index: `FROM item i CROSS JOIN item_fts ON item_fts.rowid = i.n WHERE i.locale = ? AND item_fts MATCH ?`. Use an exact last term too (see the FTS5 section): with the trailing `*`, each probe still loads the term's whole doclist. Cap the rows a page reads, as in fix 6, so a prolific sender with few matches stays bounded. | 174,403 → 7; 4,506 → 41                | None.                                                                                                                                                                                             |
| 6   | Give a channel filter a read window: each page reads at most 1,000 rows (`AND i.n <= ? AND i.n > ? - 1000`) and returns a cursor even when it found fewer than a page. Route `channel=chat` to `item_locale_idx` instead. An index on `(channel, n)` would cost +2 rows per plain turn (31 to 33), so no.                                                                                                    | 100,105 → 1,001                        | None.                                                                                                                                                                                             |
| 7   | `CREATE INDEX approval_requested_idx ON approval (requested_at, id)`, beside the partial pending index. `approval` is a child table (rule 14 allows it).                                                                                                                                                                                                                                                     | 12,903 → 42                            | +1 row per approval requested; resolving one writes nothing to it. The public-forum turn that waits goes from 38 to 39, under 40.                                                                 |
| 8   | In `complete`'s retry, find the reply through its cause: `WHERE i.cause_id = ? AND r.cause_id = ? AND i.channel = 'chat'`, binding the action's message id and its completion receipt id (`item_cause_idx`).                                                                                                                                                                                                 | 123,421 → 4                            | None.                                                                                                                                                                                             |
| 9   | In `birth` and `birthRecord`, `FROM receipt INDEXED BY receipt_occurred_at_id_idx` (the birth receipt is the first). The place's `open` retry already reads one row, in rowid order.                                                                                                                                                                                                                         | 108,727 → 1                            | None.                                                                                                                                                                                             |
| 10  | In the rollup's prune, prune the reporting agent only: `DELETE FROM agent_day WHERE agent_id = ? AND day < ?`, by the primary key. Every agent prunes its own days when it reports.                                                                                                                                                                                                                          | 100,007 → 1                            | None.                                                                                                                                                                                             |
| 11  | None now: bounded by the agent cap. The rollup's planned move to Analytics Engine (`scale.md`, "`ThinkingRollup`: one object per organisation") removes it.                                                                                                                                                                                                                                                  | 16,001                                 | —                                                                                                                                                                                                 |

Fixes 1 and 2 are the ones Sam's scenario needs first: they are per turn, they write nothing, and
together they take a mission agent's turn from thousands of rows read to tens.

## FTS5 search

A search is `item_fts MATCH ?` newest first, joined to `item` by rowid, `LIMIT 21`. Its rows read
stay at 42 at every size, because rows read counts the rows returned and joined, not FTS5's
doclist reads. Timing the same queries on the same SQLite engine (Node 25, SQLite 3.51.2, this
machine, median of 20; workerd's clock does not move during a request, so it can't be timed there)
shows the work:

| Query (newest first, 21 rows)                        | 1k      | 10k     | 100k     |
| ---------------------------------------------------- | ------- | ------- | -------- |
| A common word, exact (`allotment`, FTS5 alone)       | 0.03 ms | —       | 0.11 ms  |
| A common word as the inbox sends it (`"allotment"*`) | 0.32 ms | 1.03 ms | 4.13 ms  |
| A short prefix (`"comp"*`)                           | 0.22 ms | 3.17 ms | 20.36 ms |
| A common word in one thread, FTS first (today)       | 0.31 ms | 2.79 ms | 27.41 ms |
| The same, thread index first, `"allotment"*`         | 0.13 ms | 0.76 ms | 18.29 ms |
| The same, thread index first, exact                  | 0.04 ms | —       | 0.03 ms  |

- **The cost is the prefix.** `ftsQueryOf` (`domain/item.ts:360`) makes the last term a prefix
  (`"term"*`) so search works as you type. A prefix query merges the doclist of every token with that
  prefix, and reading it newest first needs all of it: O(matches) per page, about 4 ms per 100,000
  matches, so about 40 ms at a million. An exact term reads newest first in near-constant time.
- **Fix:** send exact terms for a submitted search, and the prefix only while typing, with at least
  three characters. An FTS5 prefix index (`prefix='3'`) did not help here: it serves only prefixes
  of exactly its lengths, and adds hidden segment writes to every arrival.
- **Filters:** see fix 5. With a selective filter, drive from the filter's index and probe FTS5 per
  row, and only with an exact term.
- **Writes:** FTS5's segment writes and merges happen at commit, outside any cursor (rule 15), so
  neither this guard nor `rows-per-turn.test.ts` sees them. Reconcile against GraphQL billing.
- **Turns never search.** No per-turn path uses FTS5 today; search is an owner's page.

## Counting

- **The hook daily cap** (stage 7, "counted from existing rows", `turnsToday`,
  `agent-store.ts:2818`) reads at most `cap` rows newest first from `item_author_idx` and stops at
  midnight UTC: 24 rows per delivery at every size (cap 20; at most 100 by `hookRules`). Bounded.
- **The budget check** (`spent`, `ledger-store.ts:507`) sums the day's `daily_total` rows (one per
  model and task) and the live reservations: 20 rows for reserve and settle at every size. Bounded.
- **The chat feed's next position** (`nextSeq`, `MAX(seq)` on the partial `item_chat_seq_idx`) reads
  one row. The place's thread and post counts are counters on its rows and read nothing.
- **The entity counts** in the item view (`entitySeen`) are the one count over history: offender 4.

## Model context

A turn reads its context in `turnParts` (`agent-store.ts:1836`): the constitution, the last nine
chat messages, the three newest inbox items since the previous chat message, and the message. A
webhook turn reads the constitution and the delivery only (4 rows). Nothing reads the whole
history to build context, and nothing summarises it.

The chat history read is bounded only while chat is dense among items: in a home that mostly gets
mail it walks the mailbox (offender 1). `settle` and `propose` call `turnParts` again to decide
taint, so a turn pays for the context twice; after fix 1 that is about 6 rows each time. The
mixed-inbox and mission homes read 12 to 16 rows per context.

## Not measured

- **FTS5's internal reads and writes,** except by the timings above, on Node's SQLite rather than
  workerd's (workerd does not allow `sqlite_version()`).
- **Time inside workerd.** Rows read is what the platform bills and the best proxy for stall time
  it reports; reconcile with GraphQL analytics before trusting it as latency.
- **What isn't SQL:** `setAlarm`, Queue sends, KV (mail routes), and `AuthRateLimiter`, which keeps
  one key through the key-value storage API and never grows.
- **D1 reads** on agent-adjacent paths (`scale.md` rule 10): not a Durable Object.
- **Statements no measured operation runs:** owner actions on tiny tables (issuing and revoking
  addresses and hooks), adoption, the refusal and revoke paths of `propose` and `resolveApproval`
  (point writes by primary key), the legacy redelivery check for items stored before home migration
  8 (a partial unique index; homes born since stage 9 never run it), the interpret seam
  (`uninterpreted`: not wired), and migrations, which run once per object per version. Each is
  listed in the inventory with why.
- **Stage 7 is in progress.** These numbers are this tree's; the guard reruns on every change, and a
  new statement that scans, or an operation that starts to grow, fails the suite.

## Operations

Rows read per operation. Plan: `indexed` (every growing table reached by `SEARCH`), `walk` (an
index or the rowid walked in order under a `LIMIT`), `fts` (an FTS5 match), `SCAN` (an unindexed
scan, or a walk behind a sort).

| Object                               | Operation                                    |    1k |    10k |    100k | Plan    | Verdict      |
| ------------------------------------ | -------------------------------------------- | ----: | -----: | ------: | ------- | ------------ |
| AgentHome (mixed inbox)              | wake (cold start)                            |   106 |    106 |     106 | indexed | bounded      |
| AgentHome (mixed inbox)              | post (owner chat)                            |     4 |      4 |       4 | indexed | bounded      |
| AgentHome (mixed inbox)              | alarm (first after cold start)               |    69 |     69 |      69 | indexed | bounded      |
| AgentHome (mixed inbox)              | turnContext (chat)                           |    16 |     16 |      16 | indexed | bounded      |
| AgentHome (mixed inbox)              | settle (chat)                                |    21 |     21 |      21 | indexed | bounded      |
| AgentHome (mixed inbox)              | alarm (warm)                                 |    18 |     18 |      18 | indexed | bounded      |
| AgentHome (mixed inbox)              | turnContext (chat, warm)                     |    14 |     14 |      14 | indexed | bounded      |
| AgentHome (mixed inbox)              | messages (catch up from a cursor)            |     5 |      5 |       5 | indexed | bounded      |
| AgentHome (mixed inbox)              | messages (first page)                        |    52 |     52 |      52 | indexed | bounded      |
| AgentHome (mixed inbox)              | trail (first page)                           |    51 |     51 |      51 | walk    | bounded      |
| AgentHome (mixed inbox)              | trail (second page)                          |   101 |    101 |     101 | walk    | bounded      |
| AgentHome (mixed inbox)              | inbox (newest)                               |    22 |     22 |      22 | walk    | bounded      |
| AgentHome (mixed inbox)              | item (chat message: owner and chat locale)   | 1,793 | 17,489 | 174,449 | indexed | **offender** |
| AgentHome (mixed inbox)              | inbox (second page)                          |    22 |     22 |      22 | indexed | bounded      |
| AgentHome (mixed inbox)              | inbox (channel: email)                       |    78 |     78 |      78 | walk    | bounded      |
| AgentHome (mixed inbox)              | inbox (channel: webhook)                     |   323 |    323 |     323 | walk    | bounded      |
| AgentHome (mixed inbox)              | inbox (channel with no items: voice)         | 1,006 | 10,015 | 100,105 | walk    | **offender** |
| AgentHome (mixed inbox)              | inbox (author: one sender)                   |    10 |     22 |      22 | indexed | bounded      |
| AgentHome (mixed inbox)              | inbox (locale: one thread)                   |     5 |      5 |       5 | indexed | bounded      |
| AgentHome (mixed inbox)              | inbox search (common word)                   |    42 |     42 |      42 | fts     | bounded      |
| AgentHome (mixed inbox)              | inbox search (rare word)                     |    42 |     42 |      42 | fts     | bounded      |
| AgentHome (mixed inbox)              | inbox search (prefix)                        |    42 |     42 |      42 | fts     | bounded      |
| AgentHome (mixed inbox)              | inbox search (common word, second page)      |   104 |    104 |     104 | fts     | bounded      |
| AgentHome (mixed inbox)              | inbox search (common word + one thread)      | 1,747 | 17,443 | 174,403 | fts     | **offender** |
| AgentHome (mixed inbox)              | inbox search (common word + one sender)      | 1,747 |  4,506 |   4,506 | fts     | **offender** |
| AgentHome (mixed inbox)              | inbox search (common word + channel webhook) |   548 |    548 |     548 | fts     | bounded      |
| AgentHome (mixed inbox)              | arrive (stranger mail)                       |     3 |      3 |       3 | indexed | bounded      |
| AgentHome (mixed inbox)              | arrive (redelivery)                          |     4 |      4 |       4 | indexed | bounded      |
| AgentHome (mixed inbox)              | admit (known mail, second address)           |     5 |      5 |       5 | indexed | bounded      |
| AgentHome (mixed inbox)              | item (mail: sender, thread, agent)           | 2,613 | 25,689 | 256,449 | indexed | **offender** |
| AgentHome (mixed inbox)              | arrive (owner mail)                          |     3 |      3 |       3 | indexed | bounded      |
| AgentHome (mixed inbox)              | alarm (warm, owner mail)                     |    19 |     19 |      19 | indexed | bounded      |
| AgentHome (mixed inbox)              | turnContext (owner mail)                     |    14 |     14 |      14 | indexed | bounded      |
| AgentHome (mixed inbox)              | settle (owner mail)                          |    19 |     19 |      19 | indexed | bounded      |
| AgentHome (mixed inbox)              | receiveHook (instruction, daily cap)         |    24 |     24 |      24 | indexed | bounded      |
| AgentHome (mixed inbox)              | turnContext (webhook)                        |     4 |      4 |       4 | indexed | bounded      |
| AgentHome (mixed inbox)              | propose (public forum: waits)                |    22 |     22 |      22 | indexed | bounded      |
| AgentHome (mixed inbox)              | approvals (pending)                          |     2 |      2 |       2 | walk    | bounded      |
| AgentHome (mixed inbox)              | approvals (all)                              |   132 |  1,293 |  12,903 | SCAN    | **offender** |
| AgentHome (mixed inbox)              | approvals (granted)                          |   130 |  1,291 |  12,901 | SCAN    | **offender** |
| AgentHome (mixed inbox)              | resolveApproval (grant)                      |     8 |      8 |       8 | indexed | bounded      |
| AgentHome (mixed inbox)              | alarm (granted action)                       |    16 |     16 |      16 | indexed | bounded      |
| AgentHome (mixed inbox)              | actionContext                                |     4 |      4 |       4 | indexed | bounded      |
| AgentHome (mixed inbox)              | complete (action)                            |    10 |     10 |      10 | indexed | bounded      |
| AgentHome (mixed inbox)              | complete (retry)                             | 1,255 | 12,361 | 123,421 | walk    | **offender** |
| AgentHome (mixed inbox)              | propose (forum: runs)                        |    22 |     22 |      22 | indexed | bounded      |
| AgentHome (mixed inbox)              | hooks (list)                                 |    24 |     24 |      24 | indexed | bounded      |
| AgentHome (mixed inbox)              | addresses (list)                             |     2 |      2 |       2 | indexed | bounded      |
| AgentHome (mixed inbox)              | profile                                      |     1 |      1 |       1 | indexed | bounded      |
| AgentHome (mixed inbox)              | birthRecord                                  | 1,114 | 10,897 | 108,727 | SCAN    | **offender** |
| AgentHome (mixed inbox)              | birth (retry)                                | 1,111 | 10,894 | 108,724 | SCAN    | **offender** |
| AgentHome (mixed inbox)              | amend                                        |     2 |      2 |       2 | indexed | bounded      |
| AgentHome (mixed inbox)              | alarm (listing)                              |    15 |     15 |      15 | indexed | bounded      |
| AgentHome (mission: chat every 30 s) | wake (cold start)                            | 1,057 |  5,806 |   5,806 | indexed | **offender** |
| AgentHome (mission: chat every 30 s) | post (owner chat)                            |     4 |      4 |       4 | indexed | bounded      |
| AgentHome (mission: chat every 30 s) | alarm (first after cold start)               | 1,064 |  5,809 |   5,809 | indexed | **offender** |
| AgentHome (mission: chat every 30 s) | turnContext (chat)                           |    12 |     12 |      12 | indexed | bounded      |
| AgentHome (mission: chat every 30 s) | settle (chat)                                |    17 |     17 |      17 | indexed | bounded      |
| AgentHome (mission: chat every 30 s) | alarm (warm)                                 | 1,015 |  5,761 |   5,761 | indexed | **offender** |
| AgentHome (mission: chat every 30 s) | turnContext (chat, warm)                     |    12 |     12 |      12 | indexed | bounded      |
| AgentHome (mission: chat every 30 s) | messages (catch up from a cursor)            |     5 |      5 |       5 | indexed | bounded      |
| AgentHome (mission: chat every 30 s) | messages (first page)                        |    52 |     52 |      52 | indexed | bounded      |
| AgentHome (mission: chat every 30 s) | trail (first page)                           |    51 |     51 |      51 | walk    | bounded      |
| AgentHome (mission: chat every 30 s) | trail (second page)                          |   101 |    101 |     101 | walk    | bounded      |
| AgentHome (mission: chat every 30 s) | inbox (newest)                               |    22 |     22 |      22 | walk    | bounded      |
| AgentHome (mission: chat every 30 s) | item (chat message: owner and chat locale)   | 3,049 | 30,049 | 300,049 | indexed | **offender** |
| AgentHome (mailbox: mail, no chat)   | wake (cold start)                            |   408 |    408 |     408 | indexed | bounded      |
| AgentHome (mailbox: mail, no chat)   | post (owner chat)                            |     4 |      4 |       4 | indexed | bounded      |
| AgentHome (mailbox: mail, no chat)   | alarm (first after cold start)               |   382 |    382 |     382 | indexed | bounded      |
| AgentHome (mailbox: mail, no chat)   | turnContext (chat)                           | 1,005 |  9,987 |  99,807 | indexed | **offender** |
| AgentHome (mailbox: mail, no chat)   | settle (chat)                                | 1,010 |  9,992 |  99,812 | indexed | **offender** |
| AgentHome (mailbox: mail, no chat)   | alarm (warm)                                 |    15 |     15 |      15 | indexed | bounded      |
| AgentHome (mailbox: mail, no chat)   | turnContext (chat, warm)                     | 1,005 |  9,987 |  99,807 | indexed | **offender** |
| AgentHome (mailbox: mail, no chat)   | messages (catch up from a cursor)            |     5 |      5 |       5 | indexed | bounded      |
| AgentHome (mailbox: mail, no chat)   | messages (first page)                        |     7 |      7 |       7 | indexed | bounded      |
| AgentHome (mailbox: mail, no chat)   | trail (first page)                           |    51 |     51 |      51 | walk    | bounded      |
| AgentHome (mailbox: mail, no chat)   | trail (second page)                          |   101 |    101 |     101 | walk    | bounded      |
| AgentHome (mailbox: mail, no chat)   | inbox (newest)                               |    22 |     22 |      22 | walk    | bounded      |
| AgentHome (mailbox: mail, no chat)   | item (chat message: owner and chat locale)   |    41 |     41 |      41 | indexed | bounded      |
| AgentHome (mailbox: mail, no chat)   | alarm (warm, owner mail)                     |    15 |     15 |      15 | indexed | bounded      |
| AgentHome (mailbox: mail, no chat)   | turnContext (owner mail)                     | 1,006 |  9,988 |  99,808 | indexed | **offender** |
| AgentHome (mailbox: mail, no chat)   | inbox (channel: chat)                        | 1,006 |  9,988 |  99,808 | walk    | **offender** |
| ledger                               | wake                                         |     2 |      2 |       2 | indexed | bounded      |
| ledger                               | settings                                     |     2 |      2 |       2 | indexed | bounded      |
| ledger                               | reserve and settle (with prune)              |    20 |     20 |      20 | indexed | bounded      |
| ledger                               | totals (30 days)                             |   118 |    118 |     118 | indexed | bounded      |
| ledger                               | recent (50)                                  |    51 |     51 |      51 | walk    | bounded      |
| ledger                               | alarm (reports, then reported)               |    68 |     68 |      68 | indexed | bounded      |
| ledger                               | saveSettings                                 |     6 |      6 |       6 | indexed | bounded      |
| rollup                               | report (one agent-day)                       | 1,007 | 10,007 | 100,007 | walk    | **offender** |
| rollup                               | read (30 days)                               |   161 |  1,601 |  16,001 | SCAN    | **offender** |
| place                                | profile                                      |     1 |      1 |       1 | indexed | bounded      |
| place                                | threads (first page)                         |    21 |     21 |      21 | walk    | bounded      |
| place                                | threads (second page)                        |    21 |     22 |      22 | indexed | bounded      |
| place                                | thread (busiest, first page)                 |    52 |     52 |      52 | indexed | bounded      |
| place                                | thread (busiest, a late page)                |    38 |     38 |      38 | indexed | bounded      |
| place                                | startThread (agent action)                   |     4 |      4 |       4 | indexed | bounded      |
| place                                | reply (agent action)                         |     6 |      6 |       6 | indexed | bounded      |
| place                                | reply (retry of a committed action)          |     2 |      2 |       2 | indexed | bounded      |
| place                                | open (retry)                                 |     2 |      2 |       2 | walk    | bounded      |
| place                                | receipts (latest 50)                         |    50 |     50 |      50 | walk    | bounded      |

### Proposed fixes, measured

The same history, with the rewritten query (or the new index, created first).

| Object                               | Operation                                                 |    1k |   10k |  100k | Plan    | Verdict |
| ------------------------------------ | --------------------------------------------------------- | ----: | ----: | ----: | ------- | ------- |
| AgentHome (mixed inbox)              | entity seen, capped (owner and chat locale)               |   406 |   406 |   406 | indexed | bounded |
| AgentHome (mixed inbox)              | inbox search + one thread, thread index first, exact term |     7 |     7 |     7 | fts     | bounded |
| AgentHome (mixed inbox)              | inbox search + one sender, sender index first, exact term |    17 |    41 |    41 | fts     | bounded |
| AgentHome (mixed inbox)              | inbox channel filter, at most 1,000 rows a page           | 1,001 | 1,001 | 1,001 | indexed | bounded |
| AgentHome (mixed inbox)              | complete (retry), reply found through its cause           |     4 |     4 |     4 | indexed | bounded |
| AgentHome (mixed inbox)              | birth receipt, INDEXED BY the trail index                 |     1 |     1 |     1 | walk    | bounded |
| AgentHome (mixed inbox)              | entity seen, capped (sender, thread, agent, address)      |   939 | 1,283 | 1,322 | indexed | bounded |
| AgentHome (mixed inbox)              | approvals (all), with approval (requested_at, id)         |    42 |    42 |    42 | walk    | bounded |
| AgentHome (mixed inbox)              | approvals (granted), with approval (requested_at, id)     |    43 |    43 |    43 | walk    | bounded |
| AgentHome (mission: chat every 30 s) | entity seen, capped (owner and chat locale)               |   406 |   406 |   406 | indexed | bounded |
| AgentHome (mailbox: mail, no chat)   | entity seen, capped (owner and chat locale)               |    21 |    21 |    21 | indexed | bounded |
| AgentHome (mailbox: mail, no chat)   | turn history read by the chat locale                      |     6 |     6 |     6 | indexed | bounded |
| rollup                               | prune the reporting agent only, by its primary key        |     1 |     1 |     1 | indexed | bounded |

## Statement inventory

Every SQL statement in the four stores, where it is, and the measured operations that ran it. `${…}` is a column list or a filter built in code. `sql.ts` holds the migration and meta statements the ledger and the rollup share; the place has its own.

### AgentHome

| Where               | Statement                                                                                            | Operations that ran it                                                                                                                                                    |
| ------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| agent-store.ts:286  | `UPDATE item SET trust = 'self' WHERE channel = 'chat' AND author = (SELECT 'agent:' \|\| agent_id…` | migration (once per object)                                                                                                                                               |
| agent-store.ts:299  | `SELECT COALESCE(MAX(n), 0) AS legacy FROM item`                                                     | migration (once per object)                                                                                                                                               |
| agent-store.ts:303  | `INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.va…`   | migration (once per object)                                                                                                                                               |
| agent-store.ts:337  | `INSERT INTO hook (id, given_to, label, trust, scope, daily_turns, scheme, secret, issued_at, re…`   | migration (once per object)                                                                                                                                               |
| agent-store.ts:759  | `CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL)`                     | wake (cold start); birth (retry)                                                                                                                                          |
| agent-store.ts:776  | `SELECT value FROM meta WHERE key = ?`                                                               | wake (cold start); post (owner chat); birth (retry)                                                                                                                       |
| agent-store.ts:783  | `INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.va…`   | migrate, interpreted (meta upsert)                                                                                                                                        |
| agent-store.ts:799  | `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('meta', 'profile') LIMIT 1`        | wake (cold start)                                                                                                                                                         |
| agent-store.ts:851  | `UPDATE profile SET organization_id = ?, born_by = ?, jurisdiction = ?`                              | adopt (pre-stage-4 homes; profile row only)                                                                                                                               |
| agent-store.ts:861  | `SELECT * FROM profile LIMIT 1`                                                                      | wake (cold start); post (owner chat); alarm (first after cold start); turnContext (chat); settle (chat); and 42 more                                                      |
| agent-store.ts:866  | `INSERT INTO receipt (id, actor, verb, target, target_version, result, content_hash, occurred_at…`   | post (owner chat); settle (chat); arrive (stranger mail); arrive (owner mail); settle (owner mail); and 6 more                                                            |
| agent-store.ts:898  | `SELECT * FROM receipt WHERE verb = 'create' AND target = ? ORDER BY occurred_at LIMIT 1`            | birth (retry)                                                                                                                                                             |
| agent-store.ts:926  | `INSERT INTO profile (agent_id, name, purpose, version, born_at, updated_at, organization_id, bo…`   | birth (setup)                                                                                                                                                             |
| agent-store.ts:968  | `INSERT INTO mail_address (id, local_part, given_to, label, accept, sender, until, issued_at, re…`   | birth, issueAddress (setup)                                                                                                                                               |
| agent-store.ts:983  | `SELECT * FROM mail_address WHERE id = ?`                                                            | arrive (stranger mail); arrive (redelivery); admit (known mail, second address); arrive (owner mail)                                                                      |
| agent-store.ts:1013 | `SELECT * FROM mail_address WHERE issued_at < ? OR (issued_at = ? AND id < ?) ORDER BY issued_at…`   | addresses, second page (tiny table)                                                                                                                                       |
| agent-store.ts:1023 | `SELECT * FROM mail_address ORDER BY issued_at DESC, id DESC LIMIT ?`                                | addresses (list)                                                                                                                                                          |
| agent-store.ts:1061 | `UPDATE mail_address SET revoked_at = ? WHERE id = ?`                                                | revokeAddress (owner action, by primary key)                                                                                                                              |
| agent-store.ts:1108 | `UPDATE profile SET name = ?, purpose = ?, discoverable = ?, version = ?, updated_at = ?`            | amend                                                                                                                                                                     |
| agent-store.ts:1117 | `INSERT INTO outbox (id, kind, payload, created_at) VALUES (?, 'listing', ?, ?)`                     | amend                                                                                                                                                                     |
| agent-store.ts:1132 | `SELECT * FROM receipt WHERE occurred_at < ? OR (occurred_at = ? AND id < ?) ORDER BY occurred_a…`   | trail (second page)                                                                                                                                                       |
| agent-store.ts:1142 | `SELECT * FROM receipt ORDER BY occurred_at DESC, id DESC LIMIT ?`                                   | trail (first page)                                                                                                                                                        |
| agent-store.ts:1156 | `SELECT id, kind, payload FROM outbox ORDER BY created_at, id LIMIT ?`                               | wake (cold start); alarm (first after cold start); alarm (warm); alarm (warm, owner mail); alarm (granted action); alarm (listing)                                        |
| agent-store.ts:1186 | `SELECT ${…} FROM item WHERE id = ?`                                                                 | post (owner chat); alarm (first after cold start); turnContext (chat); settle (chat); alarm (warm); and 17 more                                                           |
| agent-store.ts:1202 | `SELECT ${…} FROM receipt WHERE id = ?`                                                              | settle (chat); item (chat message: owner and chat locale); arrive (redelivery); admit (known mail, second address); item (mail: sender, thread, agent); and 6 more        |
| agent-store.ts:1212 | `SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM item WHERE channel = 'chat'`                          | post (owner chat); alarm (first after cold start); settle (chat); alarm (warm); settle (owner mail); and 3 more                                                           |
| agent-store.ts:1248 | `INSERT INTO item (id, channel, locale, author, trust, subject, body, content_hash, external_id,…`   | post (owner chat); settle (chat); arrive (stranger mail); arrive (owner mail); settle (owner mail); and 4 more                                                            |
| agent-store.ts:1274 | `INSERT OR IGNORE INTO edge (from_key, kind, to_key, item_id, created_at) VALUES (?, ?, ?, ?, ?)`    | arrive (stranger mail); arrive (owner mail)                                                                                                                               |
| agent-store.ts:1290 | `INSERT INTO entity (key, label, first_seen, last_seen, items) VALUES (?, ?, ?, ?, 1) ON CONFLIC…`   | post (owner chat); settle (chat); arrive (stranger mail); arrive (owner mail); settle (owner mail); and 4 more                                                            |
| agent-store.ts:1311 | `SELECT MAX(at) AS last_seen, COUNT(*) AS items FROM ( SELECT n, received_at AS at FROM item WHE…`   | item (chat message: owner and chat locale); item (mail: sender, thread, agent)                                                                                            |
| agent-store.ts:1392 | `SELECT ${…} FROM item WHERE external_id = ? AND author = ? AND external_id IS NOT NULL AND n <=…`   | redelivery check for items stored before home migration 8 (partial unique index; homes born since stage 9 never run it)                                                   |
| agent-store.ts:1411 | `SELECT ${…} FROM item WHERE channel = 'chat' AND seq > ? ORDER BY seq LIMIT ?`                      | messages (catch up from a cursor); messages (first page)                                                                                                                  |
| agent-store.ts:1456 | `UPDATE item SET status = 'thinking', seq = ? WHERE id = ? AND channel = 'chat' AND status = 'de…`   | alarm (first after cold start); alarm (warm)                                                                                                                              |
| agent-store.ts:1463 | `UPDATE item SET status = 'thinking' WHERE id = ? AND channel <> 'chat' AND status = 'delivered'`    | alarm (warm, owner mail)                                                                                                                                                  |
| agent-store.ts:1494 | `SELECT n, id, author, status FROM item WHERE locale = ? AND n > ? AND channel = 'chat' ORDER BY…`   | alarm (first after cold start); alarm (warm); alarm (warm, owner mail); alarm (granted action); alarm (listing)                                                           |
| agent-store.ts:1553 | `SELECT n, id, status FROM item WHERE n > ? AND channel <> 'chat' ORDER BY n LIMIT ?`                | alarm (first after cold start); alarm (warm); alarm (warm, owner mail); alarm (granted action); alarm (listing)                                                           |
| agent-store.ts:1600 | `SELECT n, channel, status, received_at FROM item WHERE n < ? ORDER BY n DESC LIMIT ?`               | wake (cold start)                                                                                                                                                         |
| agent-store.ts:1623 | `SELECT n, author, status FROM item WHERE locale = ? AND n < ? AND channel = 'chat' ORDER BY n D…`   | wake (cold start); alarm (first after cold start)                                                                                                                         |
| agent-store.ts:1731 | `UPDATE item SET status = ?, reason = ? WHERE id = ?`                                                | settle (owner mail)                                                                                                                                                       |
| agent-store.ts:1739 | `UPDATE item SET status = ?, reason = ?, seq = ? WHERE id = ?`                                       | settle (chat); propose (public forum: waits); propose (forum: runs)                                                                                                       |
| agent-store.ts:1873 | `SELECT ${…} FROM item WHERE channel = 'chat' AND n < ? ORDER BY n DESC LIMIT ?`                     | turnContext (chat); settle (chat); turnContext (chat, warm); turnContext (owner mail); settle (owner mail); and 2 more                                                    |
| agent-store.ts:1904 | `SELECT ${…} FROM item WHERE n > ? AND n < ? AND channel <> 'chat' ORDER BY n DESC LIMIT ?`          | turnContext (chat); settle (chat); turnContext (chat, warm); propose (public forum: waits); propose (forum: runs)                                                         |
| agent-store.ts:1916 | `SELECT * FROM action WHERE id = ?`                                                                  | propose (public forum: waits); resolveApproval (grant); alarm (granted action); actionContext; complete (action); and 2 more                                              |
| agent-store.ts:1921 | `SELECT * FROM action WHERE message_id = ?`                                                          | turnContext (chat); turnContext (chat, warm); turnContext (owner mail); turnContext (webhook); propose (public forum: waits); propose (forum: runs)                       |
| agent-store.ts:1926 | `SELECT * FROM approval WHERE id = ?`                                                                | propose (public forum: waits); resolveApproval (grant); propose (forum: runs)                                                                                             |
| agent-store.ts:1931 | `SELECT * FROM approval WHERE action_id = ?`                                                         | alarm (granted action); actionContext; complete (action)                                                                                                                  |
| agent-store.ts:1940 | `SELECT 1 AS known FROM action WHERE destination = ? AND status = 'completed' LIMIT 1`               | propose (public forum: waits); propose (forum: runs)                                                                                                                      |
| agent-store.ts:2136 | `INSERT INTO action (id, message_id, cause_receipt_id, initiator, tool, destination, visibility,…`   | propose (public forum: waits); propose (forum: runs)                                                                                                                      |
| agent-store.ts:2160 | `INSERT INTO approval (id, action_id, reason, status, requested_at) VALUES (?, ?, ?, 'pending', …`   | propose (public forum: waits); propose (forum: runs)                                                                                                                      |
| agent-store.ts:2195 | `UPDATE action SET receipt_id = ? WHERE id = ?`                                                      | propose, refused path (by primary key)                                                                                                                                    |
| agent-store.ts:2284 | `SELECT i.* FROM item i JOIN receipt r ON r.id = i.receipt_id WHERE r.cause_id = ? AND i.channel…`   | complete (retry)                                                                                                                                                          |
| agent-store.ts:2333 | `UPDATE action SET status = ?, reason = ?, result = ?, receipt_id = ?, destination = ?, updated_…`   | complete (action)                                                                                                                                                         |
| agent-store.ts:2413 | `UPDATE approval SET status = ?, resolved_by = ?, resolved_at = ?, receipt_id = ? WHERE id = ?`      | resolveApproval (grant)                                                                                                                                                   |
| agent-store.ts:2423 | `UPDATE action SET status = 'ready', updated_at = ? WHERE id = ?`                                    | resolveApproval (grant)                                                                                                                                                   |
| agent-store.ts:2428 | `INSERT INTO outbox (id, kind, payload, created_at) VALUES (?, 'action', ?, ?)`                      | resolveApproval (grant)                                                                                                                                                   |
| agent-store.ts:2435 | `UPDATE action SET status = 'refused', reason = 'approval_revoked', receipt_id = ?, updated_at =…`   | resolveApproval, revoke path (by primary key)                                                                                                                             |
| agent-store.ts:2480 | `SELECT p.*, a.tool AS a_tool, a.destination AS a_destination, a.initiator AS a_initiator, a.inp…`   | approvals (pending); approvals (all); approvals (granted)                                                                                                                 |
| agent-store.ts:2521 | `SELECT ${…} FROM receipt WHERE verb = 'create' AND target = ? ORDER BY occurred_at, id LIMIT 1`     | birthRecord                                                                                                                                                               |
| agent-store.ts:2529 | `SELECT m.* FROM mail_address m JOIN receipt r ON r.id = m.receipt_id WHERE r.cause_id = ? ORDER…`   | birthRecord                                                                                                                                                               |
| agent-store.ts:2571 | `INSERT OR IGNORE INTO edge (from_key, kind, to_key, item_id, created_at) VALUES (?, 'via', ?, ?…`   | arrive (redelivery); admit (known mail, second address)                                                                                                                   |
| agent-store.ts:2580 | `INSERT INTO entity (key, label, first_seen, last_seen, items) VALUES (?, NULL, ?, ?, 1) ON CONF…`   | admit (known mail, second address)                                                                                                                                        |
| agent-store.ts:2818 | `SELECT status, reason, received_at FROM item WHERE author = ? ORDER BY n DESC LIMIT ?`              | receiveHook (instruction, daily cap); hooks (list)                                                                                                                        |
| agent-store.ts:2833 | `SELECT * FROM hook WHERE id = ?`                                                                    | receiveHook (instruction, daily cap); turnContext (webhook)                                                                                                               |
| agent-store.ts:2871 | `INSERT INTO hook (id, given_to, label, trust, scope, daily_turns, scheme, secret, issued_at, re…`   | issueHook (setup)                                                                                                                                                         |
| agent-store.ts:2896 | `SELECT * FROM hook WHERE issued_at < ? OR (issued_at = ? AND id < ?) ORDER BY issued_at DESC, i…`   | hooks, second page (tiny table)                                                                                                                                           |
| agent-store.ts:2905 | `SELECT * FROM hook ORDER BY issued_at DESC, id DESC LIMIT ?`                                        | hooks (list)                                                                                                                                                              |
| agent-store.ts:2915 | `SELECT received_at FROM item WHERE author = ? ORDER BY n DESC LIMIT 1`                              | hooks (list)                                                                                                                                                              |
| agent-store.ts:2955 | `UPDATE hook SET revoked_at = ? WHERE id = ?`                                                        | revokeHook (owner action, by primary key)                                                                                                                                 |
| agent-store.ts:2957 | `DELETE FROM secret WHERE name = ?`                                                                  | revokeHook of the legacy hook (one row)                                                                                                                                   |
| agent-store.ts:3012 | `SELECT ${…}, snippet(item_fts, -1, ?, ?, '…', 16) AS snippet FROM item_fts JOIN item i ON i.n =…`   | inbox search (common word); inbox search (rare word); inbox search (prefix); inbox search (common word, second page); inbox search (common word + one thread); and 2 more |
| agent-store.ts:3024 | `SELECT ${…} FROM item i ${…} ORDER BY i.n DESC LIMIT ?`                                             | inbox (newest); item (chat message: owner and chat locale); inbox (second page); inbox (channel: email); inbox (channel: webhook); and 5 more                             |
| agent-store.ts:3040 | `SELECT ${…} FROM item i ${…}`                                                                       | item: thread, caused, causedBy (counted under item; same plans as inbox)                                                                                                  |
| agent-store.ts:3056 | `SELECT from_key, kind, to_key, item_id, created_at FROM edge WHERE from_key = ?`                    | item (chat message: owner and chat locale); item (mail: sender, thread, agent)                                                                                            |
| agent-store.ts:3109 | `SELECT key, label, first_seen FROM entity WHERE key IN (${…})`                                      | item (chat message: owner and chat locale); item (mail: sender, thread, agent)                                                                                            |
| agent-store.ts:3129 | `SELECT ${…} FROM receipt WHERE cause_id = ? ORDER BY occurred_at DESC, id DESC LIMIT ?`             | item (chat message: owner and chat locale); item (mail: sender, thread, agent)                                                                                            |
| agent-store.ts:3146 | `SELECT ${…} FROM item WHERE n > ? ORDER BY n LIMIT ?`                                               | uninterpreted: the interpret seam, not wired (interpreter is null)                                                                                                        |
| agent-store.ts:3162 | `DELETE FROM outbox WHERE id = ?`                                                                    | alarm (granted action); alarm (listing)                                                                                                                                   |

### Ledger

| Where               | Statement                                                                                          | Operations that ran it                                                                                                 |
| ------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| ledger-store.ts:149 | `INSERT INTO reservation_new SELECT id, organization_id, day, agent, task, model, host, cause_id…` | migration (once per object)                                                                                            |
| ledger-store.ts:173 | `INSERT INTO usage_new SELECT id, organization_id, at, day, agent, task, model, host, input_toke…` | migration (once per object)                                                                                            |
| ledger-store.ts:184 | `INSERT INTO pending_report_new SELECT day, mark FROM pending_report`                              | migration (once per object)                                                                                            |
| ledger-store.ts:340 | `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta' LIMIT 1`                    | wake                                                                                                                   |
| ledger-store.ts:362 | `SELECT organization_id, agent_id, name, seq FROM owner WHERE id = 1`                              | settings; reserve and settle (with prune); totals (30 days); recent (50); alarm (reports, then reported); saveSettings |
| ledger-store.ts:375 | `INSERT INTO owner (id, organization_id, agent_id, name, seq) VALUES (1, ?, ?, ?, 0)`              | first call of a ledger (setup)                                                                                         |
| ledger-store.ts:386 | `UPDATE owner SET name = ? WHERE id = 1`                                                           | an agent renamed (one row)                                                                                             |
| ledger-store.ts:393 | `UPDATE owner SET seq = seq + 1 WHERE id = 1`                                                      | reserve and settle (with prune); saveSettings                                                                          |
| ledger-store.ts:395 | `INSERT INTO pending_report (day, mark) VALUES (?, (SELECT seq FROM owner WHERE id = 1)) ON CONF…` | reserve and settle (with prune); saveSettings                                                                          |
| ledger-store.ts:410 | `SELECT body, version, updated_at, updated_by FROM settings WHERE id = 1`                          | settings; reserve and settle (with prune); alarm (reports, then reported); saveSettings                                |
| ledger-store.ts:437 | `SELECT body, sealed_key FROM settings WHERE id = 1`                                               | reserve and settle (with prune); saveSettings                                                                          |
| ledger-store.ts:467 | `INSERT INTO settings (id, body, sealed_key, version, updated_at, updated_by) VALUES (1, ?, ?, 1…` | saveSettings                                                                                                           |
| ledger-store.ts:507 | `SELECT COALESCE(SUM(cost), 0) AS total FROM daily_total WHERE day = ?`                            | reserve and settle (with prune)                                                                                        |
| ledger-store.ts:509 | `SELECT COALESCE(SUM(estimate), 0) AS total FROM reservation WHERE day = ? AND created_at > ?`     | reserve and settle (with prune)                                                                                        |
| ledger-store.ts:519 | `INSERT INTO usage (${…}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`           | reserve and settle (with prune)                                                                                        |
| ledger-store.ts:540 | `INSERT INTO daily_total (${…}) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (day, ag…` | reserve and settle (with prune)                                                                                        |
| ledger-store.ts:603 | `INSERT INTO reservation (id, organization_id, day, agent, task, model, host, cause_id, estimate…` | reserve and settle (with prune)                                                                                        |
| ledger-store.ts:667 | `SELECT ${…} FROM usage WHERE id = ?`                                                              | reserve and settle (with prune)                                                                                        |
| ledger-store.ts:673 | `SELECT id, organization_id, day, agent, task, model, host, cause_id, estimate, created_at FROM …` | reserve and settle (with prune)                                                                                        |
| ledger-store.ts:703 | `DELETE FROM reservation WHERE id = ?`                                                             | reserve and settle (with prune)                                                                                        |
| ledger-store.ts:714 | `DELETE FROM reservation WHERE id IN (SELECT id FROM reservation WHERE created_at < ? ORDER BY c…` | reserve and settle (with prune)                                                                                        |
| ledger-store.ts:719 | `DELETE FROM usage WHERE id IN (SELECT id FROM usage WHERE at < ? ORDER BY at LIMIT 100)`          | reserve and settle (with prune)                                                                                        |
| ledger-store.ts:723 | `DELETE FROM daily_total WHERE rowid IN (SELECT rowid FROM daily_total WHERE day < ? ORDER BY da…` | reserve and settle (with prune)                                                                                        |
| ledger-store.ts:734 | `SELECT ${…} FROM daily_total WHERE day >= ? AND day <= ? ORDER BY day`                            | totals (30 days)                                                                                                       |
| ledger-store.ts:748 | `SELECT ${…} FROM usage ORDER BY at DESC, id DESC LIMIT ?`                                         | recent (50)                                                                                                            |
| ledger-store.ts:761 | `SELECT day FROM pending_report LIMIT 1`                                                           | ThinkingLedger.alarm: hasPendingReports (tiny table)                                                                   |
| ledger-store.ts:776 | `SELECT day FROM pending_report ORDER BY day DESC LIMIT ?`                                         | alarm (reports, then reported)                                                                                         |
| ledger-store.ts:788 | `SELECT ${…} FROM daily_total WHERE day = ?`                                                       | alarm (reports, then reported)                                                                                         |
| ledger-store.ts:802 | `DELETE FROM pending_report WHERE day = ? AND mark <= ?`                                           | alarm (reports, then reported)                                                                                         |
| sql.ts:70           | `CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL)`                   | wake                                                                                                                   |
| sql.ts:72           | `SELECT value FROM meta WHERE key = 'schema_version'`                                              | wake                                                                                                                   |
| sql.ts:79           | `INSERT INTO meta (key, value) VALUES ('schema_version', ?) ON CONFLICT (key) DO UPDATE SET valu…` | migrate (once per version)                                                                                             |

### Rollup

| Where               | Statement                                                                                          | Operations that ran it |
| ------------------- | -------------------------------------------------------------------------------------------------- | ---------------------- |
| rollup-store.ts:118 | `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta' LIMIT 1`                    | wake (schema read)     |
| rollup-store.ts:140 | `SELECT organization_id FROM owner WHERE id = 1`                                                   | report (one agent-day) |
| rollup-store.ts:143 | `INSERT INTO owner (id, organization_id) VALUES (1, ?)`                                            | first report (setup)   |
| rollup-store.ts:161 | `SELECT seq FROM agent_day WHERE agent_id = ? AND day = ?`                                         | report (one agent-day) |
| rollup-store.ts:169 | `INSERT INTO agent_day (agent_id, day, seq) VALUES (?, ?, ?) ON CONFLICT (agent_id, day) DO UPDA…` | report (one agent-day) |
| rollup-store.ts:181 | `INSERT INTO daily_total (day, agent_id, model, task, calls, answered, failed, refused, input_to…` | report (one agent-day) |
| rollup-store.ts:205 | `INSERT INTO agent (agent_id, name, daily_budget, seq, reported_at) VALUES (?, ?, ?, ?, ?) ON CO…` | report (one agent-day) |
| rollup-store.ts:226 | `DELETE FROM daily_total WHERE rowid IN (SELECT rowid FROM daily_total WHERE day < ? ORDER BY da…` | report (one agent-day) |
| rollup-store.ts:231 | `DELETE FROM agent_day WHERE rowid IN (SELECT rowid FROM agent_day WHERE day < ? ORDER BY day LI…` | report (one agent-day) |
| rollup-store.ts:241 | `SELECT agent_id, name, daily_budget, reported_at FROM agent ORDER BY name, agent_id`              | read (30 days)         |
| rollup-store.ts:252 | `SELECT day, agent_id, model, task, calls, answered, failed, refused, input_tokens, output_token…` | read (30 days)         |

### Place

| Where              | Statement                                                                                          | Operations that ran it                                                                                    |
| ------------------ | -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| place-store.ts:110 | `INSERT INTO place_new SELECT * FROM place`                                                        | migration (once per object)                                                                               |
| place-store.ts:327 | `CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL)`                   | migrate                                                                                                   |
| place-store.ts:330 | `SELECT value FROM meta WHERE key = 'schema_version'`                                              | migrate                                                                                                   |
| place-store.ts:337 | `INSERT INTO meta (key, value) VALUES ('schema_version', ?) ON CONFLICT (key) DO UPDATE SET valu…` | migrate (once per version)                                                                                |
| place-store.ts:354 | `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('meta', 'place') LIMIT 1`        | isBorn (schema read)                                                                                      |
| place-store.ts:398 | `SELECT ${…} FROM receipt WHERE verb = 'create' ORDER BY rowid LIMIT 1`                            | open (retry)                                                                                              |
| place-store.ts:408 | `INSERT INTO place (place_id, slug, title, description, type, visibility, version, created_by, c…` | open (setup)                                                                                              |
| place-store.ts:449 | `SELECT ${…} FROM thread WHERE (last_post_at, id) < (?, ?) ORDER BY last_post_at DESC, id DESC L…` | threads (second page)                                                                                     |
| place-store.ts:458 | `SELECT ${…} FROM thread ORDER BY last_post_at DESC, id DESC LIMIT ?`                              | threads (first page)                                                                                      |
| place-store.ts:475 | `SELECT ${…} FROM post WHERE thread_id = ? AND seq > ? ORDER BY seq LIMIT ?`                       | thread (busiest, first page); thread (busiest, a late page)                                               |
| place-store.ts:521 | `INSERT INTO thread (id, title, author, created_at, last_post_at, post_count, opening_post_id) V…` | startThread (agent action)                                                                                |
| place-store.ts:532 | `UPDATE place SET thread_count = thread_count + 1, post_count = post_count + 1, last_post_at = M…` | startThread (agent action)                                                                                |
| place-store.ts:575 | `SELECT id FROM post WHERE id = ? AND thread_id = ?`                                               | reply with replyTo: the parent check (unique index on (id, thread_id)); ran in the template, not measured |
| place-store.ts:596 | `UPDATE thread SET post_count = post_count + 1, last_post_at = MAX(last_post_at, ?) WHERE id = ?`  | reply (agent action)                                                                                      |
| place-store.ts:602 | `UPDATE place SET post_count = post_count + 1, last_post_at = MAX(COALESCE(last_post_at, 0), ?)`   | reply (agent action)                                                                                      |
| place-store.ts:615 | `SELECT ${…} FROM receipt ORDER BY rowid DESC LIMIT ?`                                             | receipts (latest 50)                                                                                      |
| place-store.ts:632 | `SELECT ${…}, input_hash FROM receipt WHERE actor = ? AND action_id = ?`                           | startThread (agent action); reply (agent action); reply (retry of a committed action)                     |
| place-store.ts:647 | `SELECT ${…} FROM receipt WHERE id = ?`                                                            | startThread retry: the create receipt by primary key                                                      |
| place-store.ts:662 | `SELECT ${…} FROM post WHERE id = ?`                                                               | reply (retry of a committed action)                                                                       |
| place-store.ts:668 | `SELECT ${…} FROM place WHERE singleton = 1`                                                       | profile; startThread (agent action); reply (agent action); open (retry)                                   |
| place-store.ts:674 | `SELECT ${…} FROM thread WHERE id = ?`                                                             | thread (busiest, first page); thread (busiest, a late page); reply (agent action)                         |
| place-store.ts:687 | `INSERT INTO post (id, thread_id, reply_to, author, body, content_hash, created_at) VALUES (?, ?…` | startThread (agent action); reply (agent action)                                                          |
| place-store.ts:703 | `INSERT INTO receipt (${…}, input_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`      | startThread (agent action); reply (agent action)                                                          |
