# Scan budget

A Durable Object is single-threaded. A statement that walks an agent's whole history stalls that
agent for as long as the walk takes, and an agent on a mission runs several turns a minute. So
every query a Durable Object runs must read a number of rows that does not grow with history: O(1)
or O(log n), never O(n). This is `scale.md` rule 1 ("nothing returns all of anything that can
grow") applied to rows read, not just rows returned.

`src/lib/composition/scan-guard.test.ts` proves it, or names each place it doesn't. Measured on
`feature/agents-and-places`, 2026-12-12, with agents stage 7 in progress; remeasured the same day
after fixes 1, 2 and 4 to 10 (home migration 10). Two offenders stay by decision: 3 (a cold start
reads back a day of items) and 11 (the rollup reads every agent).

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
  writes nothing, except one index on `approval` (+1 row per approval requested) and the edge index
  extended in place (the same entries, so the same rows).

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
10k and 100k, and why each stays. The guard holds each to its numbers (10% slack) and fails when one
is fixed, so the list stays exact; a new offender fails the suite. Since the fixes it holds offender
3's two operations and offender 11's one, and nothing else.

**Capped pages.** An inbox page whose filter finds little reads up to a fixed cap
(`inboxRules.pageReadMax`, 1,000) at any size past the cap, so its reads at 1k (below the cap) say
nothing about 100k. The guard names those operations (`capped`) and holds each, at both sizes, to
three times the cap plus 25: the window's index entries, the item row of each to check the rest of
the filter, and the window again for the next cursor when the page came out short.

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
cursor reports, as its writes aren't (rule 15). A search's rows read is every match FTS5's iterator
hands to SQLite, including the ones a rowid bound then throws away, plus the rows joined to them
(see FTS5 search). It is not the doclist work behind those matches, so the FTS5 section measures
that work by time as well.

## Verdicts

Before the fixes, twenty-one of 101 operations read more as history grows. After them, three of
106 do, all by decision (offenders 3 and 11), and six inbox pages read up to a fixed cap. The
offenders, in order of harm, as first measured (rows read at 100k) and what became of each:

**Per turn** (several times a minute for an agent on a mission):

1. **A turn's model context walked the whole mailbox.** `turnContext`, and `settle` and `propose`,
   which re-read the turn's parts to decide taint (`turnParts`). In a home whose recent items are
   mostly mail, the chat history read walked back through every item to find nine chat messages:
   99,807 rows per turn, twice per turn. **Fixed:** 7.
2. **The alarm reread every chat item since the last mail.** `arrivalsPending` selected
   `channel <> 'chat'` past the arrival watermark, which moved only on arrivals: 5,761 rows a turn
   on a mission agent, unbounded while the object stays warm. **Fixed:** 14.
3. **A cold start reads back a day of items** (`recoverArrivalPosition`, `agent-store.ts:1647`):
   5,806 rows for a mission agent, and the first alarm after it reads forward over the same day
   (5,923). Once per cold start, not per turn, and it grows with a day's traffic, not with history.
   **Stays** (Sam, 2026-12-12). The way out, if the meters show busy agents cold-starting, is fix 3
   below.

**Per view** (an owner opening a page):

4. **The item view counted every item an entity ever touched** (`entitySeen`): 174,449 rows for a
   chat message, 256,449 for a mail, 300,049 on the mission agent. **Fixed:** 448, 1,369 and 448.
5. **Search with a thread or sender filter walked every match** (`inbox`): 174,403 rows for a common
   word in one thread. **Fixed:** 15 (63 for one sender).
6. **A channel filter on a rare channel walked the whole inbox**: 100,105 rows for a channel with no
   items; 99,808 for `channel=chat` in a mailbox. **Fixed:** at most 1,003 a page; 19.
7. **The approvals list sorted every approval ever asked for**: 12,903 rows, a full scan and a sort,
   for every page but the pending one. **Fixed:** 42.

**Retries and recovery** (rare, but each one stalls the object):

8. **A retried `complete`** found the reply by joining `item` to `receipt` on a column `item` has no
   index for: 123,421 rows. **Fixed:** 7.
9. **`birthRecord` and a retried `birth`** scanned and sorted every receipt to find the first:
   108,727 rows. With no planner statistics, SQLite prefers a full scan and sort to walking
   `receipt_occurred_at_id_idx` with a filter. **Fixed:** 6 and 3.

**The organisation's rollup** (grows with agents, not with one agent's history):

10. **Every report pruned `agent_day` by day across all agents**: its primary key starts with
    `agent_id`, so the prune walked the whole table: 100,007 rows a report. **Fixed:** 6.
11. **Every read returns every agent** (`rollup-store.ts:247`, `:258`): 16,001 rows for 500 agents
    over 30 days. Bounded by the five-agent cap today, and already a known ceiling in `scale.md`
    (the decided move to Analytics Engine). **Stays** (Sam, 2026-12-12).

Everything else is bounded: posting, arriving, the hook daily cap, settling, proposing and
completing actions, the change feed, the trail, inbox pages, plain search, the ledger, and the
place.

## Fixes

As built, each measured on the same 100k history. None writes a row more per turn except fix 7
(`rows-per-turn.test.ts`: the public-forum turn that waits goes from 31 to 32 home rows, 38 to 39
with the ledger, under the trigger of 40; every other turn path is unchanged).

| #   | Fix, as built                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Rows read at 100k, before → after                                                 | Rows written                                                                                                                                                 |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | `turnParts` reads chat history by the chat locale: `WHERE locale = ? AND channel = 'chat' AND n < ? ORDER BY n DESC LIMIT ?` with `chatLocale`, from `item_locale_idx`. Every chat item has that locale (`chatDraft`; `arrive` refuses chat), so the rows are the same. `turn-context.test.ts` pins it: a snapshot written by the code before the change, of every turn's context, taint, reply and proposed action in a home that mostly gets mail, still matches.                                                                                                                                                                                                                                                                                        | 99,807 → 7 (turnContext); 99,812 → 12 (settle)                                    | None.                                                                                                                                                        |
| 2   | `arrivalsPending` reads every item past the arrival watermark (`WHERE n > ? ORDER BY n LIMIT ?`) and returns chat rows as never starting a turn, so `handOnArrivals` moves the watermark past them too. Each item is read once by the arrival pass. Chat is still handed on only by the turn watermark.                                                                                                                                                                                                                                                                                                                                                                                                                                                    | 5,761 → 14 (the whole warm alarm)                                                 | None.                                                                                                                                                        |
| 3   | Not built (stays). If the meters show cold starts of busy agents, add `CREATE INDEX item_root_idx ON item (n) WHERE channel <> 'chat' AND status IS NOT NULL` and read recovery and the arrival pass from it (turn roots only).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | 5,806 (unchanged)                                                                 | The index would be +1 row per turn-starting arrival: owner mail from 31 to 32, over the trigger, so re-open the row diet first.                              |
| 4   | `entitySeen` reads last seen from the newest entry of each index: the newest item by `item_author_idx` and by `item_locale_idx` (`ORDER BY n DESC LIMIT 1`), and `MAX(created_at)` of each edge kind that names the key, the kinds found by a skip-scan of `edge_to_idx` (a recursive `MIN(kind) … kind > ?`, one probe per kind, so a kind added later is counted without a code change). The count takes at most 101 from each and is shown capped (`inboxRules.entityItemsCounted`: 101 means "100+"). Home migration 10 extends `edge_to_idx` to `(to_key, kind, created_at)`, keeping its name. A `via` edge's time is when that address was used, so an address's last seen is now its last use rather than the arrival time of the item it carried. | 174,449 → 448 (chat message); 256,449 → 1,369 (mail); 300,049 → 448 (mission)     | None per item: the extended index has the same entries, so an edge still writes 2 rows. The migration rebuilds it once per home, one write per edge.         |
| 5   | With an author or a locale filter (and `channel=chat`, which is the chat locale), that index drives: `FROM (SELECT n FROM item WHERE author = ? AND n < ? ORDER BY n DESC LIMIT 1000) w CROSS JOIN item_fts ON item_fts.rowid = w.n CROSS JOIN item i ON i.n = w.n WHERE item_fts MATCH ? … ORDER BY w.n DESC`. The subquery runs as a co-routine whose order satisfies the outer `ORDER BY` (no sort), so a common word stops after a page. A filtered search sends exact terms (`ftsQueryOf(q, { prefix: false })`); an unfiltered one keeps the prefix. A page reads at most 1,000 index entries and returns a cursor below them when it found less than a page.                                                                                        | 174,403 → 15 (one thread); 4,506 → 63 (one sender); at most 2,403 for a rare word | None.                                                                                                                                                        |
| 6   | Any other channel reads a window of the 1,000 newest items below the cursor (`i.n < ? AND i.n >= ?`, the top from `MAX(n)`) and returns a cursor below the window even when it found fewer than a page; the inbox page says "Nothing matches among the newest items" with its Older button. A search with a channel probes FTS5 for each item in the window, with exact terms: FTS5 does not stop at a rowid range (measured in workerd: a `MATCH` with `rowid < ? AND rowid >= ?` read every match, 8,721 rows at 10k).                                                                                                                                                                                                                                   | 100,105 → 1,003 a page; 99,808 → 19 (`channel=chat`)                              | None.                                                                                                                                                        |
| 7   | Home migration 10: `CREATE INDEX approval_requested_idx ON approval (requested_at, id)`, beside the partial pending index. `approval` is a child table (rule 14 allows it). A page filtered to a status that is rare among approvals walks the index until it finds a page; every approval is an owner's decision, so this grows with decisions, not turns.                                                                                                                                                                                                                                                                                                                                                                                                | 12,903 → 42 (all); 12,901 → 43 (granted)                                          | +1 row per approval requested; resolving one writes nothing to it. The public-forum turn that waits goes from 31 to 32 home rows (38 to 39 with the ledger). |
| 8   | `complete`'s retry finds the reply through its cause: `WHERE i.cause_id = ? AND r.cause_id = ? AND i.channel = 'chat'`, binding the action's message id and its ending receipt id (`item_cause_idx`). The reply is always caused by the action's message (`insertReply`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | 123,421 → 7                                                                       | None.                                                                                                                                                        |
| 9   | `birth` and `birthRecord` share `birthReceipt`: `FROM receipt INDEXED BY receipt_occurred_at_id_idx … ORDER BY occurred_at, id LIMIT 1`. The birth receipt is the home's first. The place's `open` retry already reads one row, in rowid order.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | 108,727 → 6 (birthRecord); 108,724 → 3 (birth retry)                              | None.                                                                                                                                                        |
| 10  | The rollup prunes the reporting agent's day marks only: `… WHERE agent_id = ? AND day < ? ORDER BY day LIMIT 100`, by the primary key. An agent that stops reporting keeps its last few marks, which nothing reads.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | 100,007 → 6 (the whole report)                                                    | None.                                                                                                                                                        |
| 11  | Not built (stays): bounded by the agent cap. The rollup's planned move to Analytics Engine (`scale.md`, "`ThinkingRollup`: one object per organisation") removes it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | 16,001 (unchanged)                                                                | —                                                                                                                                                            |

**Migration.** Home migration 10 adds indexes only, in one transaction, and rebuilds no table (`item`,
`action` and `receipt` are foreign-key parents, rule 14). A home that fails partway keeps version 9
and its old `edge_to_idx`, and runs it again on its next wake; code from before it reads a home
after it unchanged (`home-migration.test.ts`, from versions 5, 7 and 9).

## FTS5 search

A search is `item_fts MATCH ?` newest first, joined to `item` by rowid, `LIMIT 21`. Its first page
reads 42 rows at every size: the matches FTS5 stepped over to fill the page and the items joined
to them. Rows read do not count FTS5's doclist reads. The timings below were taken on Node's
SQLite (Node 25, SQLite 3.51.2, this machine, median of 20), the same engine, and show that work:

| Query (newest first, 21 rows)                        | 1k      | 10k     | 100k     |
| ---------------------------------------------------- | ------- | ------- | -------- |
| A common word, exact (`allotment`, FTS5 alone)       | 0.03 ms | —       | 0.11 ms  |
| A common word as the inbox sends it (`"allotment"*`) | 0.32 ms | 1.03 ms | 4.13 ms  |
| A short prefix (`"comp"*`)                           | 0.22 ms | 3.17 ms | 20.36 ms |
| A common word in one thread, FTS first (today)       | 0.31 ms | 2.79 ms | 27.41 ms |
| The same, thread index first, `"allotment"*`         | 0.13 ms | 0.76 ms | 18.29 ms |
| The same, thread index first, exact                  | 0.04 ms | —       | 0.03 ms  |

- **The cost is the prefix.** `ftsQueryOf` (`domain/item.ts:376`) makes the last term a prefix
  (`"term"*`) so search works as you type. A prefix query merges the doclist of every token with that
  prefix, and reading it newest first needs all of it: O(matches) per page, about 4 ms per 100,000
  matches, so about 40 ms at a million. An exact term reads newest first in near-constant time.
- **Fix:** send exact terms for a submitted search, and the prefix only while typing, with at least
  three characters. An FTS5 prefix index (`prefix='3'`) did not help here: it serves only prefixes
  of exactly its lengths, and adds hidden segment writes to every arrival.
- **Filters (built, fixes 5 and 6):** with any filter, the inbox drives from the filter's index (or
  the newest items, for a channel) and probes FTS5 per row, with exact terms, at most 1,000 rows a
  page. An unfiltered search still sends the prefix.
- **Writes:** FTS5's segment writes and merges happen at commit, outside any cursor (rule 15), so
  neither this guard nor `rows-per-turn.test.ts` sees them. Reconcile against GraphQL billing.
- **Turns never search.** No per-turn path uses FTS5 today; search is an owner's page.

**A rowid bound skips nothing** (`src/lib/spikes/recall/probes.test.ts`, probe 2, 2026-12-13).
FTS5 reads every match from the end its order starts at until the `LIMIT` is filled or the matches
run out. A rowid bound (`<`, `<=`, `>`, `>=`) shows in the plan as taken (`INDEX 192:M2<`) but
neither skips matches before it nor stops at it. Over 100,000 items with 5,000 matches, the same in
the spike's harness and in this guard's replay:

| Query (`MATCH 'penalty'`)                       | Returned | Rows read |
| ----------------------------------------------- | -------: | --------: |
| Newest first, `LIMIT 20`, no bound              |       20 |        19 |
| `rowid < ?` keeping the oldest 50, newest first |       20 |     4,969 |
| `rowid < ?` keeping all, newest first           |       20 |        19 |
| `rowid > ?` keeping the newest 50, oldest first |       20 |     4,969 |
| `rowid > ?` keeping the newest 50, newest first |       20 |        19 |
| `rowid > ?` keeping the newest 50, no `LIMIT`   |       50 |     5,000 |
| The inbox's search, page 1 (joined, `LIMIT 21`) |       21 |        41 |
| The inbox's search, page 2 (`rowid < ?`)        |       21 |        62 |
| The inbox's search, a page 2,500 matches deep   |       21 |     2,542 |
| The inbox's search, the last page (4,990 deep)  |        9 |     5,009 |

So the inbox's newest-first paging reads every match newer than its cursor: a page at depth _d_
reads about _d_ + 42 rows. A first page is the rows returned and joined only because nothing lies
above it.

**The guard does not see paging depth.** `inbox search (common word, second page)` pages once, from
the first page's cursor, so it reads 104 at every size and passes `bounded`. A reader who pages to
the end of a common word reads every match, and the matches grow with history. No measured
operation pages deeper as history grows, so the guard's rule cannot catch it; it would take an
operation that pages to a fixed fraction of the matches. Owner search is a page an owner turns, not
a turn's path, so this stays a note.

**workerd's clock moves during a request** (probe 1, 2026-12-13). In Miniflare, with the options
both harnesses use (compatibility date 2026-07-10, a SQLite-backed object, the measured code
synchronous after one `await request.json()`), `Date.now()` and `performance.now()` both advance
with no I/O and no await: a JavaScript loop with no SQL 149 ms, 50,000 inserts in one
`transactionSync` 172 ms, one 2,000,000-row recursive CTE 263 ms. They move in whole milliseconds,
so one fast statement reads 0: in the replay, 49,828 of those 50,000 inserts each read 0 ms, though
the loop took 172 ms. That is what looks like a stopped clock. The two harnesses agree; what
differs is only whether a step is long enough to show. Cloudflare documents that production Workers
advance the clock only at I/O, as a Spectre mitigation; local workerd does not, so times inside
Miniflare are local wall time, and production code cannot time its own synchronous SQL. Time a
fast query locally as the mean of many repeats, as the recall spike does, not one run at a time.

## Counting

- **The hook daily cap** (stage 7, "counted from existing rows", `turnsToday`,
  `agent-store.ts:2890`) reads at most `cap` rows newest first from `item_author_idx` and stops at
  midnight UTC: 24 rows per delivery at every size (cap 20; at most 100 by `hookRules`). Bounded.
- **The budget check** (`spent`, `ledger-store.ts:507`) sums the day's `daily_total` rows (one per
  model and task) and the live reservations: 20 rows for reserve and settle at every size. Bounded.
- **The chat feed's next position** (`nextSeq`, `MAX(seq)` on the partial `item_chat_seq_idx`) reads
  one row. The place's thread and post counts are counters on its rows and read nothing.
- **The entity counts** in the item view (`entitySeen`) count to 101 at most, read as "100+"
  (fix 4): at most 101 entries from each index that names the key.

## Model context

A turn reads its context in `turnParts` (`agent-store.ts:1897`): the constitution, the last nine
chat messages, the three newest inbox items since the previous chat message, and the message. A
webhook turn reads the constitution and the delivery only (4 rows). Nothing reads the whole
history to build context, and nothing summarises it.

Since fix 1 the chat history is one range of `item_locale_idx`, however much mail arrived between
the messages. `settle` and `propose` call `turnParts` again to decide taint, so a turn pays for the
context twice: 7 to 12 rows each time in every measured home.

## Not measured

- **FTS5's internal reads and writes,** except by the timings above, on Node's SQLite rather than
  workerd's (workerd does not allow `sqlite_version()`). workerd's clock does move (probe 1), so
  they can be retaken there as means of repeats; they have not been.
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
- **A rare approval status.** `approvals (all)` and `approvals (granted)` are measured; a page of a
  status few approvals have walks `approval_requested_idx` until it fills (fix 7).

## Operations

**Stage 8 (live chat), measured 2026-12-13.** Six operations joined the inventory in each of the
three home histories: `latest (first page)`, `latest (an older page)`,
`messages (strict, from a cursor)`, `opening`, `live catch-up (from a cursor)`, and
`live catch-up (far behind)`. Each reads the same number of rows at 1k, 10k, and 100k, none is a
known offender or `capped`, and no statement shape is new:

- `latest` is fix 1's statement (the chat locale's range of `item_locale_idx`, newest first under a
  `LIMIT`), the feed's head (`nextSeq`'s read of the end of `item_chat_seq_idx`), and, for a cursor,
  the end of the arrival order (`MAX(n)`, the inbox's read). A page of 50 reads 52 rows, or 53 from a
  cursor. The mailbox history reads 6 or 7: a home full of mail is never walked.
- A feed cursor is now checked against the head before `messages` reads (+1 row). `messages` no
  longer reads the profile for the agent's id once any call has, so its first page reads 51 (was 52)
  and a page from a cursor at most 52.
- `opening` is seven existing reads in one call: profile 1, `latest` 52, pending approvals, the
  newest inbox page, addresses, hooks, and the trail. 158 rows in the mixed history.
- The upgrade's catch-up reads the head and at most `catchUpMax + 1` (51) rows. A client further
  behind than that is told to reload from `latest`, so no read grows with how long it was away.
- `publish`, `stream`, and `dropViewer` run no SQL. `turnContext` gained `receivedAt` and
  `answering` from rows it already read, and every operation measured before stage 8 reads what it
  read then (`turnContext (webhook)` is still 4).

Rows read per operation, after the fixes. Plan: `indexed` (every growing table reached by `SEARCH`),
`walk` (an index or the rowid walked in order under a `LIMIT`), `fts` (an FTS5 match), `SCAN` (an
unindexed scan, or a walk behind a sort). Verdict `capped`: an inbox page that reads up to its fixed
cap (see Method).

| Object                               | Operation                                                 |    1k |   10k |   100k | Plan    | Verdict              |
| ------------------------------------ | --------------------------------------------------------- | ----: | ----: | -----: | ------- | -------------------- |
| AgentHome (mixed inbox)              | wake (cold start)                                         |   106 |   106 |    106 | indexed | bounded              |
| AgentHome (mixed inbox)              | post (owner chat)                                         |     4 |     4 |      4 | indexed | bounded              |
| AgentHome (mixed inbox)              | alarm (first after cold start)                            |    69 |    69 |     69 | indexed | bounded              |
| AgentHome (mixed inbox)              | turnContext (chat)                                        |    12 |    12 |     12 | indexed | bounded              |
| AgentHome (mixed inbox)              | settle (chat)                                             |    17 |    17 |     17 | indexed | bounded              |
| AgentHome (mixed inbox)              | alarm (warm)                                              |    14 |    14 |     14 | indexed | bounded              |
| AgentHome (mixed inbox)              | turnContext (chat, warm)                                  |    12 |    12 |     12 | indexed | bounded              |
| AgentHome (mixed inbox)              | messages (catch up from a cursor)                         |     5 |     5 |      5 | indexed | bounded              |
| AgentHome (mixed inbox)              | messages (first page)                                     |    51 |    51 |     51 | indexed | bounded              |
| AgentHome (mixed inbox)              | latest (first page)                                       |    52 |    52 |     52 | indexed | bounded              |
| AgentHome (mixed inbox)              | latest (an older page)                                    |    53 |    53 |     53 | indexed | bounded              |
| AgentHome (mixed inbox)              | messages (strict, from a cursor)                          |    52 |    52 |     52 | indexed | bounded              |
| AgentHome (mixed inbox)              | opening                                                   |   158 |   158 |    158 | walk    | bounded              |
| AgentHome (mixed inbox)              | live catch-up (from a cursor)                             |     5 |     5 |      5 | indexed | bounded              |
| AgentHome (mixed inbox)              | live catch-up (far behind)                                |    52 |    52 |     52 | indexed | bounded              |
| AgentHome (mixed inbox)              | trail (first page)                                        |    51 |    51 |     51 | walk    | bounded              |
| AgentHome (mixed inbox)              | trail (second page)                                       |   101 |   101 |    101 | walk    | bounded              |
| AgentHome (mixed inbox)              | inbox (newest)                                            |    22 |    22 |     22 | walk    | bounded              |
| AgentHome (mixed inbox)              | item (chat message: owner and chat locale)                |   448 |   448 |    448 | indexed | bounded              |
| AgentHome (mixed inbox)              | inbox (second page)                                       |    22 |    22 |     22 | indexed | bounded              |
| AgentHome (mixed inbox)              | inbox (channel: email)                                    |    79 |    79 |     79 | indexed | bounded              |
| AgentHome (mixed inbox)              | inbox (channel: webhook)                                  |   324 |   324 |    324 | indexed | bounded              |
| AgentHome (mixed inbox)              | inbox (channel with no items: voice)                      | 1,003 | 1,003 |  1,003 | indexed | capped               |
| AgentHome (mixed inbox)              | inbox (author: one sender)                                |    27 |    43 |     43 | indexed | bounded              |
| AgentHome (mixed inbox)              | inbox (locale: one thread)                                |    12 |    12 |     12 | indexed | bounded              |
| AgentHome (mixed inbox)              | inbox search (common word)                                |    42 |    42 |     42 | fts     | bounded              |
| AgentHome (mixed inbox)              | inbox search (rare word)                                  |    42 |    42 |     42 | fts     | bounded              |
| AgentHome (mixed inbox)              | inbox search (prefix)                                     |    42 |    42 |     42 | fts     | bounded              |
| AgentHome (mixed inbox)              | inbox search (common word, second page)                   |   104 |   104 |    104 | fts     | bounded              |
| AgentHome (mixed inbox)              | inbox search (common word + one thread)                   |    15 |    15 |     15 | fts     | bounded              |
| AgentHome (mixed inbox)              | inbox search (common word + one sender)                   |    35 |    63 |     63 | fts     | bounded              |
| AgentHome (mixed inbox)              | inbox search (common word + channel webhook)              |   344 |   344 |    344 | fts     | bounded              |
| AgentHome (mixed inbox)              | inbox (channel with no items: voice, the next page)       |     6 | 1,002 |  1,002 | indexed | capped               |
| AgentHome (mixed inbox)              | inbox (author: the owner, channel email)                  |   774 | 3,002 |  3,002 | indexed | capped               |
| AgentHome (mixed inbox)              | inbox search (rare word + one sender)                     |    27 |   243 |  2,403 | fts     | capped               |
| AgentHome (mixed inbox)              | inbox search (rare word + channel chat)                   |   116 |   116 |    116 | fts     | capped               |
| AgentHome (mixed inbox)              | inbox search (common word + channel with no items: voice) | 1,003 | 1,003 |  1,003 | fts     | capped               |
| AgentHome (mixed inbox)              | arrive (stranger mail)                                    |     3 |     3 |      3 | indexed | bounded              |
| AgentHome (mixed inbox)              | arrive (redelivery)                                       |     4 |     4 |      4 | indexed | bounded              |
| AgentHome (mixed inbox)              | admit (known mail, second address)                        |     5 |     5 |      5 | indexed | bounded              |
| AgentHome (mixed inbox)              | item (mail: sender, thread, agent)                        |   983 | 1,330 |  1,369 | indexed | bounded              |
| AgentHome (mixed inbox)              | arrive (owner mail)                                       |     3 |     3 |      3 | indexed | bounded              |
| AgentHome (mixed inbox)              | alarm (warm, owner mail)                                  |    13 |    13 |     13 | indexed | bounded              |
| AgentHome (mixed inbox)              | turnContext (owner mail)                                  |    11 |    11 |     11 | indexed | bounded              |
| AgentHome (mixed inbox)              | settle (owner mail)                                       |    16 |    16 |     16 | indexed | bounded              |
| AgentHome (mixed inbox)              | receiveHook (instruction, daily cap)                      |    24 |    24 |     24 | indexed | bounded              |
| AgentHome (mixed inbox)              | turnContext (webhook)                                     |     4 |     4 |      4 | indexed | bounded              |
| AgentHome (mixed inbox)              | propose (public forum: waits)                             |    19 |    19 |     19 | indexed | bounded              |
| AgentHome (mixed inbox)              | approvals (pending)                                       |     2 |     2 |      2 | walk    | bounded              |
| AgentHome (mixed inbox)              | approvals (all)                                           |    42 |    42 |     42 | walk    | bounded              |
| AgentHome (mixed inbox)              | approvals (granted)                                       |    43 |    43 |     43 | walk    | bounded              |
| AgentHome (mixed inbox)              | resolveApproval (grant)                                   |     8 |     8 |      8 | indexed | bounded              |
| AgentHome (mixed inbox)              | alarm (granted action)                                    |    14 |    14 |     14 | indexed | bounded              |
| AgentHome (mixed inbox)              | actionContext                                             |     4 |     4 |      4 | indexed | bounded              |
| AgentHome (mixed inbox)              | complete (action)                                         |    10 |    10 |     10 | indexed | bounded              |
| AgentHome (mixed inbox)              | complete (retry)                                          |     7 |     7 |      7 | indexed | bounded              |
| AgentHome (mixed inbox)              | propose (forum: runs)                                     |    19 |    19 |     19 | indexed | bounded              |
| AgentHome (mixed inbox)              | hooks (list)                                              |    24 |    24 |     24 | indexed | bounded              |
| AgentHome (mixed inbox)              | addresses (list)                                          |     2 |     2 |      2 | indexed | bounded              |
| AgentHome (mixed inbox)              | profile                                                   |     1 |     1 |      1 | indexed | bounded              |
| AgentHome (mixed inbox)              | birthRecord                                               |     6 |     6 |      6 | walk    | bounded              |
| AgentHome (mixed inbox)              | birth (retry)                                             |     3 |     3 |      3 | walk    | bounded              |
| AgentHome (mixed inbox)              | amend                                                     |     2 |     2 |      2 | indexed | bounded              |
| AgentHome (mixed inbox)              | alarm (listing)                                           |    10 |    10 |     10 | indexed | bounded              |
| AgentHome (mission: chat every 30 s) | wake (cold start)                                         | 1,057 | 5,806 |  5,806 | indexed | **offender** (stays) |
| AgentHome (mission: chat every 30 s) | post (owner chat)                                         |     4 |     4 |      4 | indexed | bounded              |
| AgentHome (mission: chat every 30 s) | alarm (first after cold start)                            | 1,084 | 5,923 |  5,923 | indexed | **offender** (stays) |
| AgentHome (mission: chat every 30 s) | turnContext (chat)                                        |    12 |    12 |     12 | indexed | bounded              |
| AgentHome (mission: chat every 30 s) | settle (chat)                                             |    17 |    17 |     17 | indexed | bounded              |
| AgentHome (mission: chat every 30 s) | alarm (warm)                                              |    14 |    14 |     14 | indexed | bounded              |
| AgentHome (mission: chat every 30 s) | turnContext (chat, warm)                                  |    12 |    12 |     12 | indexed | bounded              |
| AgentHome (mission: chat every 30 s) | messages (catch up from a cursor)                         |     5 |     5 |      5 | indexed | bounded              |
| AgentHome (mission: chat every 30 s) | messages (first page)                                     |    51 |    51 |     51 | indexed | bounded              |
| AgentHome (mission: chat every 30 s) | latest (first page)                                       |    52 |    52 |     52 | indexed | bounded              |
| AgentHome (mission: chat every 30 s) | latest (an older page)                                    |    53 |    53 |     53 | indexed | bounded              |
| AgentHome (mission: chat every 30 s) | messages (strict, from a cursor)                          |    52 |    52 |     52 | indexed | bounded              |
| AgentHome (mission: chat every 30 s) | opening                                                   |   136 |   136 |    136 | walk    | bounded              |
| AgentHome (mission: chat every 30 s) | live catch-up (from a cursor)                             |     5 |     5 |      5 | indexed | bounded              |
| AgentHome (mission: chat every 30 s) | live catch-up (far behind)                                |    52 |    52 |     52 | indexed | bounded              |
| AgentHome (mission: chat every 30 s) | trail (first page)                                        |    51 |    51 |     51 | walk    | bounded              |
| AgentHome (mission: chat every 30 s) | trail (second page)                                       |   101 |   101 |    101 | walk    | bounded              |
| AgentHome (mission: chat every 30 s) | inbox (newest)                                            |    22 |    22 |     22 | walk    | bounded              |
| AgentHome (mission: chat every 30 s) | item (chat message: owner and chat locale)                |   448 |   448 |    448 | indexed | bounded              |
| AgentHome (mailbox: mail, no chat)   | wake (cold start)                                         |   408 |   408 |    408 | indexed | bounded              |
| AgentHome (mailbox: mail, no chat)   | post (owner chat)                                         |     4 |     4 |      4 | indexed | bounded              |
| AgentHome (mailbox: mail, no chat)   | alarm (first after cold start)                            |   382 |   382 |    382 | indexed | bounded              |
| AgentHome (mailbox: mail, no chat)   | turnContext (chat)                                        |     7 |     7 |      7 | indexed | bounded              |
| AgentHome (mailbox: mail, no chat)   | settle (chat)                                             |    12 |    12 |     12 | indexed | bounded              |
| AgentHome (mailbox: mail, no chat)   | alarm (warm)                                              |    14 |    14 |     14 | indexed | bounded              |
| AgentHome (mailbox: mail, no chat)   | turnContext (chat, warm)                                  |     7 |     7 |      7 | indexed | bounded              |
| AgentHome (mailbox: mail, no chat)   | messages (catch up from a cursor)                         |     5 |     5 |      5 | indexed | bounded              |
| AgentHome (mailbox: mail, no chat)   | messages (first page)                                     |     6 |     6 |      6 | indexed | bounded              |
| AgentHome (mailbox: mail, no chat)   | latest (first page)                                       |     7 |     7 |      7 | indexed | bounded              |
| AgentHome (mailbox: mail, no chat)   | latest (an older page)                                    |     6 |     6 |      6 | indexed | bounded              |
| AgentHome (mailbox: mail, no chat)   | messages (strict, from a cursor)                          |     6 |     6 |      6 | indexed | bounded              |
| AgentHome (mailbox: mail, no chat)   | opening                                                   |    91 |    91 |     91 | walk    | bounded              |
| AgentHome (mailbox: mail, no chat)   | live catch-up (from a cursor)                             |     5 |     5 |      5 | indexed | bounded              |
| AgentHome (mailbox: mail, no chat)   | live catch-up (far behind)                                |     6 |     6 |      6 | indexed | bounded              |
| AgentHome (mailbox: mail, no chat)   | trail (first page)                                        |    51 |    51 |     51 | walk    | bounded              |
| AgentHome (mailbox: mail, no chat)   | trail (second page)                                       |   101 |   101 |    101 | walk    | bounded              |
| AgentHome (mailbox: mail, no chat)   | inbox (newest)                                            |    22 |    22 |     22 | walk    | bounded              |
| AgentHome (mailbox: mail, no chat)   | item (chat message: owner and chat locale)                |    49 |    49 |     49 | indexed | bounded              |
| AgentHome (mailbox: mail, no chat)   | alarm (warm, owner mail)                                  |    12 |    12 |     12 | indexed | bounded              |
| AgentHome (mailbox: mail, no chat)   | turnContext (owner mail)                                  |     8 |     8 |      8 | indexed | bounded              |
| AgentHome (mailbox: mail, no chat)   | inbox (channel: chat)                                     |    19 |    19 |     19 | indexed | bounded              |
| ledger                               | wake                                                      |     2 |     2 |      2 | indexed | bounded              |
| ledger                               | settings                                                  |     2 |     2 |      2 | indexed | bounded              |
| ledger                               | reserve and settle (with prune)                           |    20 |    20 |     20 | indexed | bounded              |
| ledger                               | totals (30 days)                                          |   118 |   118 |    118 | indexed | bounded              |
| ledger                               | recent (50)                                               |    51 |    51 |     51 | walk    | bounded              |
| ledger                               | alarm (reports, then reported)                            |    68 |    68 |     68 | indexed | bounded              |
| ledger                               | saveSettings                                              |     6 |     6 |      6 | indexed | bounded              |
| rollup                               | report (one agent-day)                                    |     6 |     6 |      6 | indexed | bounded              |
| rollup                               | read (30 days)                                            |   161 | 1,601 | 16,001 | SCAN    | **offender** (stays) |
| place                                | profile                                                   |     1 |     1 |      1 | indexed | bounded              |
| place                                | threads (first page)                                      |    21 |    21 |     21 | walk    | bounded              |
| place                                | threads (second page)                                     |    21 |    22 |     22 | indexed | bounded              |
| place                                | thread (busiest, first page)                              |    52 |    52 |     52 | indexed | bounded              |
| place                                | thread (busiest, a late page)                             |    38 |    38 |     38 | indexed | bounded              |
| place                                | startThread (agent action)                                |     4 |     4 |      4 | indexed | bounded              |
| place                                | reply (agent action)                                      |     6 |     6 |      6 | indexed | bounded              |
| place                                | reply (retry of a committed action)                       |     2 |     2 |      2 | indexed | bounded              |
| place                                | open (retry)                                              |     2 |     2 |      2 | walk    | bounded              |
| place                                | receipts (latest 50)                                      |    50 |    50 |     50 | walk    | bounded              |

### Before and after

Every operation a fix changed, rows read at 1k, 10k and 100k.

| #   | Object                               | Operation                                  | Before (1k / 10k / 100k) | After (1k / 10k / 100k) |
| --- | ------------------------------------ | ------------------------------------------ | ------------------------ | ----------------------- |
| 1   | AgentHome (mailbox: mail, no chat)   | turnContext (chat)                         | 1,005 / 9,987 / 99,807   | 7 / 7 / 7               |
| 1   | AgentHome (mailbox: mail, no chat)   | turnContext (chat, warm)                   | 1,005 / 9,987 / 99,807   | 7 / 7 / 7               |
| 1   | AgentHome (mailbox: mail, no chat)   | settle (chat)                              | 1,010 / 9,992 / 99,812   | 12 / 12 / 12            |
| 1   | AgentHome (mailbox: mail, no chat)   | turnContext (owner mail)                   | 1,006 / 9,988 / 99,808   | 8 / 8 / 8               |
| 2   | AgentHome (mission: chat every 30 s) | alarm (warm)                               | 1,015 / 5,761 / 5,761    | 14 / 14 / 14            |
| 3   | AgentHome (mission: chat every 30 s) | wake (cold start)                          | 1,057 / 5,806 / 5,806    | 1,057 / 5,806 / 5,806   |
| 3   | AgentHome (mission: chat every 30 s) | alarm (first after cold start)             | 1,064 / 5,809 / 5,809    | 1,084 / 5,923 / 5,923   |
| 4   | AgentHome (mixed inbox)              | item (chat message: owner and chat locale) | 1,793 / 17,489 / 174,449 | 448 / 448 / 448         |
| 4   | AgentHome (mixed inbox)              | item (mail: sender, thread, agent)         | 2,613 / 25,689 / 256,449 | 983 / 1,330 / 1,369     |
| 4   | AgentHome (mission: chat every 30 s) | item (chat message: owner and chat locale) | 3,049 / 30,049 / 300,049 | 448 / 448 / 448         |
| 5   | AgentHome (mixed inbox)              | inbox search (common word + one thread)    | 1,747 / 17,443 / 174,403 | 15 / 15 / 15            |
| 5   | AgentHome (mixed inbox)              | inbox search (common word + one sender)    | 1,747 / 4,506 / 4,506    | 35 / 63 / 63            |
| 6   | AgentHome (mixed inbox)              | inbox (channel with no items: voice)       | 1,006 / 10,015 / 100,105 | 1,003 / 1,003 / 1,003   |
| 6   | AgentHome (mailbox: mail, no chat)   | inbox (channel: chat)                      | 1,006 / 9,988 / 99,808   | 19 / 19 / 19            |
| 7   | AgentHome (mixed inbox)              | approvals (all)                            | 132 / 1,293 / 12,903     | 42 / 42 / 42            |
| 7   | AgentHome (mixed inbox)              | approvals (granted)                        | 130 / 1,291 / 12,901     | 43 / 43 / 43            |
| 8   | AgentHome (mixed inbox)              | complete (retry)                           | 1,255 / 12,361 / 123,421 | 7 / 7 / 7               |
| 9   | AgentHome (mixed inbox)              | birthRecord                                | 1,114 / 10,897 / 108,727 | 6 / 6 / 6               |
| 9   | AgentHome (mixed inbox)              | birth (retry)                              | 1,111 / 10,894 / 108,724 | 3 / 3 / 3               |
| 10  | rollup                               | report (one agent-day)                     | 1,007 / 10,007 / 100,007 | 6 / 6 / 6               |
| 11  | rollup                               | read (30 days)                             | 161 / 1,601 / 16,001     | 161 / 1,601 / 16,001    |

The fixes also lowered operations that were already bounded: a chat turn's context in the mixed
inbox (16 to 12 rows) and every warm alarm (15 to 19 rows before, 10 to 14 after). Offender 3's alarm reads 2% more than before: the arrival pass now also returns the chat
rows it moves past, the same rows it used to skip.

## Statement inventory

Line numbers are as of the scan fixes (commit `9ebd55f`); stage 8 moved them, and added these call
sites of statements already listed: `latest` runs fix 1's chat-locale statement, `nextSeq`, and
`SELECT COALESCE(MAX(n), 0) + 1 AS top FROM item` (the inbox's read of the rowid's end); `messages`
and `catchUp` share `changesAfter`, the feed's range read of `item_chat_seq_idx`.

Every SQL statement in the four stores, where it is (after the fixes), and the measured operations that ran it. `${…}` is a column list or a filter built in code. `sql.ts` holds the migration and meta statements the ledger and the rollup share; the place has its own.

### AgentHome

| Where               | Statement                                                                                              | Operations that ran it                                                                                                                                             |
| ------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| agent-store.ts:286  | `UPDATE item SET trust = 'self' WHERE channel = 'chat' AND author = (SELECT 'agent:' \|\| agent_id…`   | migration (once per object)                                                                                                                                        |
| agent-store.ts:299  | `SELECT COALESCE(MAX(n), 0) AS legacy FROM item`                                                       | migration (once per object)                                                                                                                                        |
| agent-store.ts:303  | `INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.va…`     | migration (once per object)                                                                                                                                        |
| agent-store.ts:337  | `INSERT INTO hook (id, given_to, label, trust, scope, daily_turns, scheme, secret, issued_at, re…`     | migration (once per object)                                                                                                                                        |
| agent-store.ts:773  | `CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL)`                       | wake (cold start); birth (retry)                                                                                                                                   |
| agent-store.ts:790  | `SELECT value FROM meta WHERE key = ?`                                                                 | wake (cold start); post (owner chat); birth (retry)                                                                                                                |
| agent-store.ts:797  | `INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.va…`     | migrate, interpreted (meta upsert)                                                                                                                                 |
| agent-store.ts:813  | `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('meta', 'profile') LIMIT 1`          | wake (cold start)                                                                                                                                                  |
| agent-store.ts:865  | `UPDATE profile SET organization_id = ?, born_by = ?, jurisdiction = ?`                                | adopt (pre-stage-4 homes; profile row only)                                                                                                                        |
| agent-store.ts:875  | `SELECT * FROM profile LIMIT 1`                                                                        | wake (cold start); post (owner chat); alarm (first after cold start); turnContext (chat); settle (chat); and 42 more                                               |
| agent-store.ts:880  | `INSERT INTO receipt (id, actor, verb, target, target_version, result, content_hash, occurred_at…`     | post (owner chat); settle (chat); arrive (stranger mail); arrive (owner mail); settle (owner mail); and 6 more                                                     |
| agent-store.ts:935  | `INSERT INTO profile (agent_id, name, purpose, version, born_at, updated_at, organization_id, bo…`     | birth (setup)                                                                                                                                                      |
| agent-store.ts:977  | `INSERT INTO mail_address (id, local_part, given_to, label, accept, sender, until, issued_at, re…`     | birth, issueAddress (setup)                                                                                                                                        |
| agent-store.ts:992  | `SELECT * FROM mail_address WHERE id = ?`                                                              | arrive (stranger mail); arrive (redelivery); admit (known mail, second address); arrive (owner mail)                                                               |
| agent-store.ts:1022 | `SELECT * FROM mail_address WHERE issued_at < ? OR (issued_at = ? AND id < ?) ORDER BY issued_at…`     | addresses, second page (tiny table)                                                                                                                                |
| agent-store.ts:1032 | `SELECT * FROM mail_address ORDER BY issued_at DESC, id DESC LIMIT ?`                                  | addresses (list)                                                                                                                                                   |
| agent-store.ts:1070 | `UPDATE mail_address SET revoked_at = ? WHERE id = ?`                                                  | revokeAddress (owner action, by primary key)                                                                                                                       |
| agent-store.ts:1117 | `UPDATE profile SET name = ?, purpose = ?, discoverable = ?, version = ?, updated_at = ?`              | amend                                                                                                                                                              |
| agent-store.ts:1126 | `INSERT INTO outbox (id, kind, payload, created_at) VALUES (?, 'listing', ?, ?)`                       | amend                                                                                                                                                              |
| agent-store.ts:1141 | `SELECT * FROM receipt WHERE occurred_at < ? OR (occurred_at = ? AND id < ?) ORDER BY occurred_a…`     | trail (second page)                                                                                                                                                |
| agent-store.ts:1151 | `SELECT * FROM receipt ORDER BY occurred_at DESC, id DESC LIMIT ?`                                     | trail (first page)                                                                                                                                                 |
| agent-store.ts:1165 | `SELECT id, kind, payload FROM outbox ORDER BY created_at, id LIMIT ?`                                 | wake (cold start); alarm (first after cold start); alarm (warm); alarm (warm, owner mail); alarm (granted action); alarm (listing)                                 |
| agent-store.ts:1195 | `SELECT ${…} FROM item WHERE id = ?`                                                                   | post (owner chat); alarm (first after cold start); turnContext (chat); settle (chat); alarm (warm); and 17 more                                                    |
| agent-store.ts:1211 | `SELECT ${…} FROM receipt WHERE id = ?`                                                                | settle (chat); item (chat message: owner and chat locale); arrive (redelivery); admit (known mail, second address); item (mail: sender, thread, agent); and 6 more |
| agent-store.ts:1221 | `SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM item WHERE channel = 'chat'`                            | post (owner chat); alarm (first after cold start); settle (chat); alarm (warm); settle (owner mail); and 3 more                                                    |
| agent-store.ts:1257 | `INSERT INTO item (id, channel, locale, author, trust, subject, body, content_hash, external_id,…`     | post (owner chat); settle (chat); arrive (stranger mail); arrive (owner mail); settle (owner mail); and 4 more                                                     |
| agent-store.ts:1283 | `INSERT OR IGNORE INTO edge (from_key, kind, to_key, item_id, created_at) VALUES (?, ?, ?, ?, ?)`      | arrive (stranger mail); arrive (owner mail)                                                                                                                        |
| agent-store.ts:1299 | `INSERT INTO entity (key, label, first_seen, last_seen, items) VALUES (?, ?, ?, ?, 1) ON CONFLIC…`     | post (owner chat); settle (chat); arrive (stranger mail); arrive (owner mail); settle (owner mail); and 4 more                                                     |
| agent-store.ts:1325 | `WITH RECURSIVE k(kind) AS ( SELECT (SELECT MIN(kind) FROM edge WHERE to_key = ?) UNION ALL SELEC…`    | item (chat message: owner and chat locale); item (mail: sender, thread, agent)                                                                                     |
| agent-store.ts:1348 | `SELECT (SELECT MAX(at) FROM ( SELECT (SELECT received_at FROM item WHERE author = ? ORDER BY n DE…`   | item (chat message: owner and chat locale); item (mail: sender, thread, agent)                                                                                     |
| agent-store.ts:1440 | `SELECT ${…} FROM item WHERE external_id = ? AND author = ? AND external_id IS NOT NULL AND n <=…`     | redelivery check for items stored before home migration 8 (partial unique index; homes born since stage 9 never run it)                                            |
| agent-store.ts:1459 | `SELECT ${…} FROM item WHERE channel = 'chat' AND seq > ? ORDER BY seq LIMIT ?`                        | messages (catch up from a cursor); messages (first page)                                                                                                           |
| agent-store.ts:1504 | `UPDATE item SET status = 'thinking', seq = ? WHERE id = ? AND channel = 'chat' AND status = 'de…`     | alarm (first after cold start); alarm (warm)                                                                                                                       |
| agent-store.ts:1511 | `UPDATE item SET status = 'thinking' WHERE id = ? AND channel <> 'chat' AND status = 'delivered'`      | alarm (warm, owner mail)                                                                                                                                           |
| agent-store.ts:1542 | `SELECT n, id, author, status FROM item WHERE locale = ? AND n > ? AND channel = 'chat' ORDER BY…`     | alarm (first after cold start); alarm (warm); alarm (warm, owner mail); alarm (granted action); alarm (listing)                                                    |
| agent-store.ts:1604 | `SELECT n, id, channel, status FROM item WHERE n > ? ORDER BY n LIMIT ?`                               | alarm (first after cold start); alarm (warm); alarm (warm, owner mail); alarm (granted action); alarm (listing)                                                    |
| agent-store.ts:1655 | `SELECT n, channel, status, received_at FROM item WHERE n < ? ORDER BY n DESC LIMIT ?`                 | wake (cold start)                                                                                                                                                  |
| agent-store.ts:1678 | `SELECT n, author, status FROM item WHERE locale = ? AND n < ? AND channel = 'chat' ORDER BY n D…`     | wake (cold start); alarm (first after cold start)                                                                                                                  |
| agent-store.ts:1786 | `UPDATE item SET status = ?, reason = ? WHERE id = ?`                                                  | settle (owner mail)                                                                                                                                                |
| agent-store.ts:1794 | `UPDATE item SET status = ?, reason = ?, seq = ? WHERE id = ?`                                         | settle (chat); propose (public forum: waits); propose (forum: runs)                                                                                                |
| agent-store.ts:1930 | `SELECT ${…} FROM item WHERE locale = ? AND channel = 'chat' AND n < ? ORDER BY n DESC LIMIT ?`        | turnContext (chat); settle (chat); turnContext (chat, warm); turnContext (owner mail); settle (owner mail); and 2 more                                             |
| agent-store.ts:1963 | `SELECT ${…} FROM item WHERE n > ? AND n < ? AND channel <> 'chat' ORDER BY n DESC LIMIT ?`            | turnContext (chat); settle (chat); turnContext (chat, warm); propose (public forum: waits); propose (forum: runs)                                                  |
| agent-store.ts:1975 | `SELECT * FROM action WHERE id = ?`                                                                    | propose (public forum: waits); resolveApproval (grant); alarm (granted action); actionContext; complete (action); and 2 more                                       |
| agent-store.ts:1980 | `SELECT * FROM action WHERE message_id = ?`                                                            | turnContext (chat); turnContext (chat, warm); turnContext (owner mail); turnContext (webhook); propose (public forum: waits); propose (forum: runs)                |
| agent-store.ts:1985 | `SELECT * FROM approval WHERE id = ?`                                                                  | propose (public forum: waits); resolveApproval (grant); propose (forum: runs)                                                                                      |
| agent-store.ts:1990 | `SELECT * FROM approval WHERE action_id = ?`                                                           | alarm (granted action); actionContext; complete (action)                                                                                                           |
| agent-store.ts:1999 | `SELECT 1 AS known FROM action WHERE destination = ? AND status = 'completed' LIMIT 1`                 | propose (public forum: waits); propose (forum: runs)                                                                                                               |
| agent-store.ts:2195 | `INSERT INTO action (id, message_id, cause_receipt_id, initiator, tool, destination, visibility,…`     | propose (public forum: waits); propose (forum: runs)                                                                                                               |
| agent-store.ts:2219 | `INSERT INTO approval (id, action_id, reason, status, requested_at) VALUES (?, ?, ?, 'pending', …`     | propose (public forum: waits); propose (forum: runs)                                                                                                               |
| agent-store.ts:2254 | `UPDATE action SET receipt_id = ? WHERE id = ?`                                                        | propose, refused path (by primary key)                                                                                                                             |
| agent-store.ts:2346 | `SELECT i.* FROM item i JOIN receipt r ON r.id = i.receipt_id WHERE i.cause_id = ? AND r.cause_id…`    | complete (retry)                                                                                                                                                   |
| agent-store.ts:2396 | `UPDATE action SET status = ?, reason = ?, result = ?, receipt_id = ?, destination = ?, updated_…`     | complete (action)                                                                                                                                                  |
| agent-store.ts:2476 | `UPDATE approval SET status = ?, resolved_by = ?, resolved_at = ?, receipt_id = ? WHERE id = ?`        | resolveApproval (grant)                                                                                                                                            |
| agent-store.ts:2486 | `UPDATE action SET status = 'ready', updated_at = ? WHERE id = ?`                                      | resolveApproval (grant)                                                                                                                                            |
| agent-store.ts:2491 | `INSERT INTO outbox (id, kind, payload, created_at) VALUES (?, 'action', ?, ?)`                        | resolveApproval (grant)                                                                                                                                            |
| agent-store.ts:2498 | `UPDATE action SET status = 'refused', reason = 'approval_revoked', receipt_id = ?, updated_at =…`     | resolveApproval, revoke path (by primary key)                                                                                                                      |
| agent-store.ts:2543 | `SELECT p.*, a.tool AS a_tool, a.destination AS a_destination, a.initiator AS a_initiator, a.inp…`     | approvals (pending); approvals (all); approvals (granted)                                                                                                          |
| agent-store.ts:2582 | `SELECT ${…} FROM receipt INDEXED BY receipt_occurred_at_id_idx WHERE verb = 'create' AND target…`     | birthRecord; birth (retry)                                                                                                                                         |
| agent-store.ts:2601 | `SELECT m.* FROM mail_address m JOIN receipt r ON r.id = m.receipt_id WHERE r.cause_id = ? ORDER…`     | birthRecord                                                                                                                                                        |
| agent-store.ts:2643 | `INSERT OR IGNORE INTO edge (from_key, kind, to_key, item_id, created_at) VALUES (?, 'via', ?, ?…`     | arrive (redelivery); admit (known mail, second address)                                                                                                            |
| agent-store.ts:2652 | `INSERT INTO entity (key, label, first_seen, last_seen, items) VALUES (?, NULL, ?, ?, 1) ON CONF…`     | admit (known mail, second address)                                                                                                                                 |
| agent-store.ts:2890 | `SELECT status, reason, received_at FROM item WHERE author = ? ORDER BY n DESC LIMIT ?`                | receiveHook (instruction, daily cap); hooks (list)                                                                                                                 |
| agent-store.ts:2905 | `SELECT * FROM hook WHERE id = ?`                                                                      | receiveHook (instruction, daily cap); turnContext (webhook)                                                                                                        |
| agent-store.ts:2943 | `INSERT INTO hook (id, given_to, label, trust, scope, daily_turns, scheme, secret, issued_at, re…`     | issueHook (setup)                                                                                                                                                  |
| agent-store.ts:2968 | `SELECT * FROM hook WHERE issued_at < ? OR (issued_at = ? AND id < ?) ORDER BY issued_at DESC, i…`     | hooks, second page (tiny table)                                                                                                                                    |
| agent-store.ts:2977 | `SELECT * FROM hook ORDER BY issued_at DESC, id DESC LIMIT ?`                                          | hooks (list)                                                                                                                                                       |
| agent-store.ts:2987 | `SELECT received_at FROM item WHERE author = ? ORDER BY n DESC LIMIT 1`                                | hooks (list)                                                                                                                                                       |
| agent-store.ts:3027 | `UPDATE hook SET revoked_at = ? WHERE id = ?`                                                          | revokeHook (owner action, by primary key)                                                                                                                          |
| agent-store.ts:3029 | `DELETE FROM secret WHERE name = ?`                                                                    | revokeHook of the legacy hook (one row)                                                                                                                            |
| agent-store.ts:3115 | `SELECT ${…}${…} FROM (SELECT n FROM item WHERE ${…} = ? AND n < ? ORDER BY n DESC LIMIT 1000) w…`     | inbox (author: one sender); inbox (locale: one thread); inbox search (common word + one thread); inbox (channel: chat); and 4 more                                 |
| agent-store.ts:3132 | `SELECT MIN(n) AS floor, COUNT(*) AS seen FROM (SELECT n FROM item WHERE ${…} = ? AND n < ? ORDER…`    | inbox (locale: one thread); inbox (author: the owner, channel email); inbox search (rare word + one sender); and 3 more                                            |
| agent-store.ts:3140 | `SELECT 1 AS found FROM item WHERE ${…} = ? AND n < ? LIMIT 1`                                         | inbox (author: the owner, channel email); inbox search (rare word + one sender)                                                                                    |
| agent-store.ts:3156 | `SELECT COALESCE(MAX(n), 0) + 1 AS top FROM item`                                                      | inbox (channel: email); inbox (channel: webhook); inbox (channel with no items: voice); and 2 more                                                                 |
| agent-store.ts:3170 | `SELECT ${…}${…} FROM item i ${…} WHERE i.channel = ? AND i.n < ? AND i.n >= ? … ORDER BY i.n DESC…`   | inbox (channel: email); inbox (channel: webhook); inbox (channel with no items: voice); inbox search (common word + channel webhook); and 2 more                   |
| agent-store.ts:3184 | `SELECT ${…}, ${…} FROM item_fts JOIN item i ON i.n = item_fts.rowid WHERE item_fts MATCH ? ${…} ORD…` | inbox search (common word); inbox search (rare word); inbox search (prefix); inbox search (common word, second page)                                               |
| agent-store.ts:3198 | `SELECT ${…} FROM item i ${…} ORDER BY i.n DESC LIMIT ?`                                               | inbox (newest); inbox (second page)                                                                                                                                |
| agent-store.ts:3210 | `SELECT ${…} FROM item i ${…}`                                                                         | item: thread, caused, causedBy (counted under item; same plans as inbox)                                                                                           |
| agent-store.ts:3226 | `SELECT from_key, kind, to_key, item_id, created_at FROM edge WHERE from_key = ?`                      | item (chat message: owner and chat locale); item (mail: sender, thread, agent)                                                                                     |
| agent-store.ts:3279 | `SELECT key, label, first_seen FROM entity WHERE key IN (${…})`                                        | item (chat message: owner and chat locale); item (mail: sender, thread, agent)                                                                                     |
| agent-store.ts:3299 | `SELECT ${…} FROM receipt WHERE cause_id = ? ORDER BY occurred_at DESC, id DESC LIMIT ?`               | item (chat message: owner and chat locale); item (mail: sender, thread, agent)                                                                                     |
| agent-store.ts:3316 | `SELECT ${…} FROM item WHERE n > ? ORDER BY n LIMIT ?`                                                 | uninterpreted: the interpret seam, not wired (interpreter is null)                                                                                                 |
| agent-store.ts:3332 | `DELETE FROM outbox WHERE id = ?`                                                                      | alarm (granted action); alarm (listing)                                                                                                                            |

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

| Where               | Statement                                                                                            | Operations that ran it |
| ------------------- | ---------------------------------------------------------------------------------------------------- | ---------------------- |
| rollup-store.ts:118 | `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta' LIMIT 1`                      | wake (schema read)     |
| rollup-store.ts:140 | `SELECT organization_id FROM owner WHERE id = 1`                                                     | report (one agent-day) |
| rollup-store.ts:143 | `INSERT INTO owner (id, organization_id) VALUES (1, ?)`                                              | first report (setup)   |
| rollup-store.ts:161 | `SELECT seq FROM agent_day WHERE agent_id = ? AND day = ?`                                           | report (one agent-day) |
| rollup-store.ts:169 | `INSERT INTO agent_day (agent_id, day, seq) VALUES (?, ?, ?) ON CONFLICT (agent_id, day) DO UPDA…`   | report (one agent-day) |
| rollup-store.ts:181 | `INSERT INTO daily_total (day, agent_id, model, task, calls, answered, failed, refused, input_to…`   | report (one agent-day) |
| rollup-store.ts:205 | `INSERT INTO agent (agent_id, name, daily_budget, seq, reported_at) VALUES (?, ?, ?, ?, ?) ON CO…`   | report (one agent-day) |
| rollup-store.ts:231 | `DELETE FROM daily_total WHERE rowid IN (SELECT rowid FROM daily_total WHERE day < ? ORDER BY da…`   | report (one agent-day) |
| rollup-store.ts:236 | `DELETE FROM agent_day WHERE rowid IN (SELECT rowid FROM agent_day WHERE agent_id = ? AND day < ? …` | report (one agent-day) |
| rollup-store.ts:247 | `SELECT agent_id, name, daily_budget, reported_at FROM agent ORDER BY name, agent_id`                | read (30 days)         |
| rollup-store.ts:258 | `SELECT day, agent_id, model, task, calls, answered, failed, refused, input_tokens, output_token…`   | read (30 days)         |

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
