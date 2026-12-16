# Agents — recall stage plan

| Field    | Value                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Feature  | `agents`, with `thinking` (a new task kind) and `places` (a read tool)                                                                                                                                                                                                                                                                                                                                                                                   |
| Stage    | `recall`: bounded recall over years of history. Proposed as two slices, R1 (remember) and R2 (recall in the turn)                                                                                                                                                                                                                                                                                                                                        |
| Owner    | `agents` for the home (`agent-store.ts`, a new `recall-schema.ts`), the extraction consumer, and the recall tools; `thinking` for the `extract` task kind; `places` for `read_thread`                                                                                                                                                                                                                                                                    |
| Type     | Capability slice with a measured cost: new tables in the home, a Queue consumer, read-only tools in the turn                                                                                                                                                                                                                                                                                                                                             |
| Order    | R1 after stage 7, R2 after stage 8, both before stage 11 (Subscriptions and wakes). See "Where it slots in"                                                                                                                                                                                                                                                                                                                                              |
| Sources  | [ADR 0004](../../../../docs/architecture/decisions/0004-agents-live-in-durable-objects-memory-is-a-graph-index.md) §3; [ADR 0006](../../../../docs/architecture/decisions/0006-agents-read-the-world-from-shared-files-recall-is-a-graph.md) §2, §7; ADRs 0005, 0008, 0009; [`scale.md`](../../../../docs/architecture/scale.md) rules 1, 3, 9, 12, 13, 15; the [history-cost note](../../../../docs/architecture/agent-history-storage-cost-options.md) |
| Baseline | The spike: [`src/lib/spikes/recall/`](../../../../src/lib/spikes/recall/recall.test.ts)                                                                                                                                                                                                                                                                                                                                                                  |

## Outcome

An agent with three years of history answers a question that spans enrolments, assessments, due
dates, submissions, penalties, challenges, and what it read, by reading a few dozen rows, not by
paging keyword searches. "Which forum?" is answered from the cause chain or from the record of what
the agent read, without opening every forum. Each fact in the answer cites the span it came from.

Measured on a synthetic home of 1,000,000 items (below): the designed sequence for the first
acceptance question reads **49 rows** for its claim steps, the same 49 as at 10,000 items, in about
half a millisecond. Today's keyword search reads **2,946,717 rows** over **949 pages** and holds the
home's single thread for **24 seconds** (at 3,000,000 items: 26.9 million rows, 455 seconds; the
claim steps still read 49). "Which forum?" costs **3 rows** through the cause chain.

The price is paid at write time: about **2 rows per extracted item** at the spike's mix (4 if item
mentions are kept), **4 rows per thread read**, **86 bytes per item**, and **$16–19 per million short
items** of model time on the owner's key ($76–103 per million 2 KB emails).

## Why this stage exists

Sam's concern is that the design is scan-heavy. A mission agent runs several turns a minute for
years. Today its home stores items, FTS5 search, and structural edges (`from`, `in-locale`,
`caused-by`, `sent-to`, `reply-to`, `mentions`). Nothing records an enrolment, an assessment, a due
date, a submission, a penalty, or a challenge. Reading a forum leaves no record at all. Only actions
have a cause chain (the stage 6 receipts). So the model can only run keyword searches, page through
them, and read what comes back. The spike measures what that costs.

**Acceptance question 1.** "Which courses was the owner enrolled in, which of those had an assessment
in July that was submitted 3 days late, where the late penalty is being challenged because of
something read on one of the forums: which forum?"

**Acceptance question 2.** Having found the eligible forums (the course's forums), which one held the
post that motivated the challenge? Answered **without checking every forum**.

ADR 0004 and ADR 0006 describe the mechanism (extraction into time-bounded claims, structural versus
semantic edges, read pointers, recall seeded by FTS5 and exact lookup and expanded one or two hops).
None of it is built, and it is not on `NEXT.md`.

## Step 1: the spike

### What it is

`src/lib/spikes/recall/recall.test.ts` and `recall-spike.worker.js`. Vitest only collects tests under
`src/`, so the spike lives in `src/lib/spikes/recall/`. It imports no production code except the
model catalogue's prices, and nothing imports it. It runs two SQLite-backed Durable Objects in
Miniflare (workerd, as `rows-per-turn.test.ts` does):

- **The home.** Today's item store (item, author and locale indexes, the FTS5 external-content table)
  plus the proposed tables: `entity` with integer ids, `alias`, `claim` (`WITHOUT ROWID`, keyed
  `(s, p, valid_from, id)`, with a reverse index), `mention`, `read_ptr`, `extraction`, `day_n`.
- **The world.** Forum posts with a `(place, posted_at)` index and an FTS5 index whose `place` column
  stands in for ADR 0009's shared search index.

It seeds a home of N items over three years (2024-01-01 to 2026-11-30), N/20 thread reads, and N/2
forum posts. The owner took 27 courses over nine terms. Hubs are built in: every chat names the
owner; a quarter of all items come from one LMS sender; four courses (COMP2041 among them) get half
of all forum traffic, so a busy forum holds about 21,000 posts at N = 1,000,000. Distractors are
planted for each step: a July assessment 3 days late that was never challenged, one challenged but 2
days late, a June case, a July 2025 case, a course dropped on 20 June, a due date moved from 10 to
14 July, an outage thread in a forum of a course the owner was not taking, and a "late penalty"
thread in the right course's general forum. "Late penalty", "challenge", and "July" occur in tens of
thousands of ordinary items, as they would.

Every query is measured inside the object: the cursor's `rowsRead` (what Durable Objects bill), its
`EXPLAIN QUERY PLAN`, and wall time. workerd's clock moves in whole milliseconds, so designed steps
are timed as the mean of 50 repeats; naive searches are timed once, page by page.

```text
# 10k and 100k, about 8 s
bunx vitest run src/lib/spikes/recall
# adds 1M, about 2.2 min; each size's results land in results.json as meta.recall
RECALL_SPIKE_LARGE=1 RECALL_SPIKE_SIZES=10000,100000,1000000 \
  bunx vitest run src/lib/spikes/recall --reporter=json --outputFile=results.json
```

Any size of 1,000,000 or more needs `RECALL_SPIKE_LARGE=1`. Seeding 1,000,000 items, their
extraction, 50,000 reads, 500,000 posts, and a bare comparison home took 75 seconds. A separate
3,000,000-item run (`RECALL_SPIKE_SIZES=3000000`) seeded in 205 seconds into a 1.3 GB home and took
12 minutes in all, most of it the naive search.

### What the probes found first

Two facts about workerd's SQLite changed the design before the main run:

1. **FTS5's `rowsRead` counts every match the iterator steps over, and a rowid bound does not stop
   it.** FTS5 reads every match from the end its order starts at until the `LIMIT` is filled, and a
   bound on either side neither skips matches nor stops the walk. Over 100,000 items with 5,000
   matches, `MATCH 'penalty' AND rowid > ?` keeping the newest 50 reads 5,000 rows with no `LIMIT`
   and 4,969 oldest first under `LIMIT 20` (19 newest first, where the limit fills before the bound
   matters). Paging newest first with `rowid < ?` reads every match newer than the page
   (`src/lib/spikes/recall/probes.test.ts`, probe 2). So keyword paging costs grow with depth, and
   "search only the items past the watermark" cannot be an FTS query. The tail is scanned by `n`
   instead (bounded by the lag).
2. **A `WITHOUT ROWID` claim keyed by `(s, p, valid_from, id)` costs 2 rows with an entity object and
   1 with a literal**, against 3 and 2 for a rowid table with a forward index. The key is the
   forward index. Updating `superseded_by` costs 1.

Also: FTS5's `rowsRead` counts the matches its iterator hands to SQLite, not the postings it reads
to find them, so a selective full-text step looks cheaper in rows than it is in time. Tier 3 below reads 10 rows and takes 11.5 ms.

## Measured results

Rows read are the platform's `rowsRead`. Times are wall time inside the Durable Object on Sam's
machine (Miniflare on Windows, warm pages), so compare them with each other, not with production.
Hub hops are the mean of 5 repeats, so "<0.2 ms" means under the clock's resolution.
The naive approach runs the searches a model would need with today's `inbox(q)` tool (terms ANDed,
newest first, 20 a page) until every relevant item has been seen. The script knows which items are
relevant; a real model would not, so the naive figures are a lower bound.

### Question 1: courses, July, 3 days late, challenged

| Items     | Designed: claim steps 0–5 | Designed: tail (1 day of lag) | Designed: tool calls, bytes returned | Designed: time | Naive: rows read | Naive: pages (tool calls) | Naive: bytes returned | Naive: time |
| --------- | ------------------------: | ----------------------------: | -----------------------------------: | -------------: | ---------------: | ------------------------: | --------------------: | ----------: |
| 10,000    |                        49 |                             9 |                           13, 1.2 KB |        0.12 ms |              930 |                        17 |                 48 KB |        1 ms |
| 100,000   |                        49 |                            91 |                           13, 1.6 KB |        0.16 ms |           32,329 |                       101 |                354 KB |      210 ms |
| 1,000,000 |                        49 |                           913 |                           13, 2.3 KB |        0.52 ms |        2,946,717 |                       949 |              3,459 KB |      24.0 s |
| 3,000,000 |                        49 |                         2,740 |                           13, 3.7 KB |        1.34 ms |       26,884,395 |                     2,849 |             10,478 KB |       455 s |

At 1,000,000 items the naive pages break down as: "enrolled" 437 pages (49,858 matches), "challenge
late penalty" 304 pages (50,382 matches), "COMP3311 July" 67 pages (to establish that the dropped
course has nothing), and 141 pages for the per-course and per-assignment searches. An earlier
identical run measured the naive sequence at 17.4 s; wall time varies, rows do not. At 3,000,000
items the naive sequence held the object for 455 seconds, seven and a half minutes.

### Question 2: which forum

| Items     | Tier 1: cause chain | Tier 2: reads, topic first | Tier 2: reads, forum first | Tier 2: candidate reads in window | Tier 3: shared index (rows, time) | Naive: eligible forums, window (rows, bytes) | Naive: eligible forums, all time | Naive: every forum, window |
| --------- | ------------------: | -------------------------: | -------------------------: | --------------------------------: | --------------------------------: | -------------------------------------------: | -------------------------------: | -------------------------: |
| 10,000    |                   3 |                         20 |                         29 |                                 4 |                        4, 0.16 ms |                                   18, 1.5 KB |                       624, 58 KB |       265 rows, 150 forums |
| 100,000   |                   3 |                         56 |                         95 |                                24 |                         6, 1.8 ms |                                 153, 13.6 KB |                    6,232, 580 KB |     1,271 rows, 150 forums |
| 1,000,000 |                   3 |                        305 |                        941 |                               285 |                       10, 11.5 ms |                                1,363, 127 KB |                   62,529, 5.8 MB |    11,336 rows, 150 forums |
| 3,000,000 |                   3 |                        825 |                      2,702 |                               826 |                       26, 28.8 ms |                                4,309, 402 KB |                 188,348, 17.6 MB |    33,700 rows, 150 forums |

All three tiers name the same forum at every size (the test asserts it). Tier 3 returned the right
post plus one noise post at 1,000,000 items: it is a short list to read, not a verdict. The naive
"eligible forums, window" column already assumes question 1 was answered by claims; without them the
agent knows neither the forums nor the window.

### Growth (rows read ∝ N^b, fitted between 100,000 and 1,000,000, then 1,000,000 and 3,000,000)

| Sequence                               |          b | Why                                                                                  |
| -------------------------------------- | ---------: | ------------------------------------------------------------------------------------ |
| Designed, question 1 claim steps       | 0.00, 0.00 | Bounded by the owner's enrolments and assessments, not by history                    |
| Designed, tier 1                       | 0.00, 0.00 | Three point reads                                                                    |
| Designed, tail                         | 1.00, 1.00 | One day of lag; the spike's arrival rate grows with N. Bounded by lag × arrival rate |
| Designed, tier 2 (topic first)         | 0.74, 0.91 | Bounded by reads in the window; the spike's read rate grows with N                   |
| Naive, question 1                      | 1.96, 2.01 | Matches grow with N, and each page re-reads every match newer than it: quadratic     |
| Naive, question 2 (eligible, all time) | 1.00, 1.00 | Every post in three forums                                                           |

The spike holds three years fixed and raises activity, so "grows with N" for the tail and tier 2
means "grows with arrivals or reads per day", not "grows with years of history". An agent with a
steady rate and a longer life reads the same rows in tiers 1 and 2 and in the tail.

### Hubs (1,000,000 items)

| Hop                                                  | Rows read |    Time | Plan                                              |
| ---------------------------------------------------- | --------: | ------: | ------------------------------------------------- |
| Every item from the LMS (structural, `author` index) |   250,040 | 11.0 ms | `item_author_idx (author=?)`                      |
| Every claim about the owner                          |   150,354 |  8.4 ms | `claim` key `(s=?)`                               |
| The owner's `enrolled-in` claims                     |        29 |  0.2 ms | `claim` key `(s=? AND p=?)`                       |
| Every mention of COMP2041                            |    45,725 |  1.2 ms | `mention` key `(e=?)`                             |
| COMP2041's mentions in July 2026 (`day_n` bound)     | 2 + 4,286 |  2.2 ms | `day_n`, then `mention` key `(e=? AND src range)` |
| COMP2041's newest mentions, `LIMIT 1,001`            |     1,001 |  0.6 ms | `mention` key                                     |
| COMP2041 `has-assessment`                            |         6 | <0.2 ms | `claim` key `(s=? AND p=?)`                       |
| `resolve("Software Construction")`, `"COMP2041"`     |    3 each | <0.2 ms | `alias` key                                       |
| `resolve("Data Structures")` (two courses)           |         5 | <0.2 ms | `alias` key                                       |

### Write side

Measured over 2,000 new items, 2,000 thread reads, 400 supersessions, and 400 new nodes, each in its
own transaction, appended to the home at each size. Rows are identical at every size.

| Write                                                                   | Rows (measured) | Bytes (measured)                                                     |
| ----------------------------------------------------------------------- | --------------: | -------------------------------------------------------------------- |
| An item as the spike stores it today (item, indexes, FTS5)              |               5 | 352 per item at 1M (bare home)                                       |
| Extraction record                                                       |               1 | in the 86 below                                                      |
| A claim, node object / literal                                          |           2 / 1 |                                                                      |
| A mention                                                               |               1 |                                                                      |
| A day mark                                                              |  0.001 per item |                                                                      |
| **Extraction per item at the spike's mix** (0.38 claims, 2.17 mentions) |        **3.93** | **86 per item** (full home 437 − bare 352 at 1M; 84 at 10k and 100k) |
| The same without item mention rows (decision 3)                         |        **1.76** | less (not measured separately)                                       |
| A thread read: pointer + 2 topic mentions                               |            3.99 | 98–184 (page-granular)                                               |
| A bare read pointer                                                     |               2 | 96–102                                                               |
| A supersession (close + new claim)                                      |               3 |                                                                      |
| A new node with two aliases                                             |               4 |                                                                      |

The 1.76 is exact arithmetic on measured per-statement counts (extraction 1, claims 0.761, day marks
0.001), not an estimate.

### Model cost per extracted item

From the catalogue (`thinking/adapters/openrouter/catalogue.ts`, priced 2026-12-09) with the repo's
own token estimate (4 characters a token, `adapters/in-memory/model-gateway.ts`). Measured inputs:
the spike's item bodies average 113 bytes and its extraction answers 106 bytes. Design parameters,
not measurements: a 1,500-token cached instruction and 300 tokens of candidate nodes per call, 20
items per call.

| Item                                                  | DeepSeek V4.1 Flash | Claude Haiku 5.5 | Gemini 3.8 Flash |
| ----------------------------------------------------- | ------------------: | ---------------: | ---------------: |
| Spike item (113 B body, 106 B answer), measured sizes |           16.5 µUSD |        18.7 µUSD |       153.9 µUSD |
| 2 KB email, 3 claims and 5 nodes (≈400 B answer)      |            ≈76 µUSD |        ≈103 µUSD |                — |
| 5 KB email, same answer                               |           ≈114 µUSD |        ≈180 µUSD |                — |

Output tokens dominate short items (DeepSeek $0.48 and Haiku $0.50 per million output tokens);
input dominates long mail. Per million extracted items that is **$16–19** for short items and
**$76–180** for real mail, paid by the owner. The rows for the same million items cost **$1.76–3.93**
at $1 per million rows, paid by the platform.

## Testing the coordinator's position

1. **"Pay at write time to keep reads bounded": yes, but not for the reason given.** Row reads are
   cheap: the naive question 1 at 1,000,000 items reads 2.9 million rows, which is **$0.003**. What
   it really costs is the home's single thread held for 17–24 seconds (every chat, mail, and alarm
   for that agent waits), 949 tool calls, and 3.46 MB of search results (about 865,000 tokens) put
   in front of a model. At Haiku's input price that is at least **$0.09 per question** before any
   reasoning, and it grows quadratically. Extracting the same million items costs $16–19 once. The
   write-time bill is justified after a few hundred questions on cost alone, and at once on latency.
2. **"Hops never expand through hubs": confirmed.** Untyped hops from the owner or the LMS read
   150,000–250,000 rows at 1M; the typed hop reads 29. Degree caps are a backstop, not the
   mechanism: a cap of 1,000 on COMP2041's mentions returns an arbitrary newest 1,000. Typed
   predicates and time bounds are what keep reads small.
3. **"Claims carry validity, so in July is an index range": confirmed for point events, qualified for
   intervals.** Due dates and submissions are key ranges (7 and 6 rows). Enrolments are intervals,
   found by `valid_from < end of July` and filtered on `valid_to`: 28 rows, every enrolment that began
   before August. That is bounded by the owner's enrolments, which is fine here; a subject with
   thousands of long intervals under one predicate would need a bucketed index.
4. **"Which forum, in three tiers": confirmed, with two dependencies.** Tier 1 is 3 rows, but only if
   actions record what they read (`cites`). Tier 2 is 305 rows at 1M, but only if reads leave
   pointers with topics; without topics it narrows to 285 candidate threads, which is not an answer.
   Tier 3 is 10 rows and 11.5 ms, but its index is ADR 0009's shared world, which is proposed, not
   built. Until it exists, "never seen" means scanning the eligible forums' posts in the window: 3
   forums opened, 1,363 rows, 127 KB of text at 1M. Bounded by eligible forums, never every forum.
5. **"Read pointers and extraction need their own row budget": confirmed.** A plain turn that
   extracts the owner's message adds about 2 rows; an action turn about 4; each thread read 4. On
   the history-cost note's 9 billion chats a month, each row is $9,000 a month, so the lean design
   adds about $18,000 a month there and the version with item mentions about $36,000. That is why
   it is a separate budget, and why decision 3 drops item mentions.

## Decisions

### 1. Extraction at write time: yes

Extract asynchronously after arrival, on the watermark the home already keeps
(`interpreted_through`, `ports/interpreter.ts`), in a Queue consumer, on the owner's key. Arrival
writes nothing for it. Recommendation: build it, because the measured alternative is quadratic.

### 2. Claims are `WITHOUT ROWID`, keyed `(s, p, valid_from, id)`

With one partial reverse index `(o, p, valid_from)`. 2 rows per claim, 1 for a literal. The key
serves every forward question in the acceptance set; the reverse index serves "what challenges this
penalty". `claim` is not a foreign-key parent, so its shape can still change after it ships, unlike
`receipt`, `item`, and `action`.

### 3. Item mention rows: not in R1

Item mentions were 2.17 of the 3.93 rows per extracted item (55%). Neither acceptance question uses
them: the challenge's topics come from its extraction record's node list, and the forum hop uses
mentions on read pointers. A node-in-a-window hop over items is the only thing they buy, and at a hub
it costs 4,286 rows for one month anyway. Keep the node list in the extraction record (0 extra rows),
write mention rows only for read pointers' topics, and add item mentions later if the recall
evaluation set misses without them.

### 4. An extraction record only when the item produced something

One row, keyed by `n`, holding the claim ids and node ids. It makes re-extraction idempotent by
version and makes erasure exact. An item that names nothing writes nothing.

### 5. Hubs: typed, time-bounded, capped

The owner and the agent are always hubs and never get mention rows. Every recall tool takes a
predicate or a window. A hop that could still be large reads `LIMIT cap + 1` (cap 1,000) and returns
`truncated: true`.

### 6. Read pointers: one per thread read, topics from the reading turn

`id = seen_at × 8 + k`, so the rowid is the time index and `read_place_idx (place)` is
`(place, seen_at)` for free. 2 rows, plus 1 per topic (at most 2). The turn that read the thread
names its topics in its answer, so pointers cost no extra model call. This stage adds the first tool
that reads a forum (`read_thread`), so the pointer and the read arrive together.

### 7. Actions cite what their turn read

An action records the read pointer ids its turn used as `cites`, in the action row and the action's
item `meta`. 0 extra rows. This is tier 1, and it extends ADR 0005's cause chain from "who asked" to
"what it read".

### 8. Tier 3 waits for ADR 0009; the interim is a bounded scan

`world.search(places, terms, window)` goes behind the `World` port. Until the shared index exists,
the adapter opens only the eligible places and reads their posts in the window, and says so.
Recommendation: do not build an index for this stage; stage 12's experiments decide the substrate.

### 9. The extraction model: a new `extract` task kind, Haiku 5.5 first

Route `extract`: Claude Haiku 5.5, then DeepSeek V4.1 Flash. DeepSeek is 12% cheaper on short items
and 26–37% cheaper on mail, but ADR 0004 names extraction quality as the main recall risk, and the
evaluation set should pick the default, not the price list.

**Picked 2026-12-14 (Sam):** the evaluation set picked Muse Ember. The route is now Muse Ember 1.1
(free), then Muse Ember, then Haiku 5.5. The free model scored 94.6% / 93.6% and 97.7% / 91.5%,
the paid one 97.8% / 92.6–94.7%, Haiku 5.5 about 82% / 76% ("Measurements"). The free model is
rate-limited (one batch in 20 calls was refused), so a refused call falls to the paid one. Free
calls cost 0, so a cap of 0 is now checked on its own: it still pauses all thinking. Batches of 20, one reservation per batch,
inside the agent's daily budget. No key, no extraction.

### 10. What is extracted

Every `instruction` item and every action's item. `content` items only for channels the owner turns
on (privacy, below). The agent's plain replies (`self`) never.

### 11. The tail is a scan by `n`, not a keyword search

Items past `extracted_through` are read by rowid and matched by `LIKE`. At one day of lag that is 913
rows at 1M items (0.4 ms). An FTS5 query bounded by rowid reads every match in the home (probe 1).

### 12. Recall tools are read-only and bounded

They are not actions: no cause needed, allowed in a tainted turn, not counted against "one action per
message". At most 12 calls per turn and 20 rows per answer (`recallRules`). This turns the turn from
one model call into a bounded loop, which is R2's main cost and risk.

### 13. A separate recall budget

Counted on a new `recall` meter stream, never folded into the turn's 31 and 40. Targets below.

### 14. Backlog: newest first, opt-in

Existing homes extract backwards from the newest item, a day's budget at a time, when the owner turns
recall on. Production holds one agent today, so the backlog is small now and grows with every month
R1 waits.

## Where it slots in NEXT.md

The coordinator suggests before stage 11. I agree, and recommend splitting it:

- **R1, remember (after stage 7).** The extraction consumer, the tables, `read_thread` with pointers,
  `cites` on actions, the `recall` meter. It is asynchronous and changes nothing in the turn, so it
  does not collide with stage 8. It cannot start before stage 7 merges: both are home migrations in
  `agent-store.ts`, which stages 7 and 9 treat as one sequential builder.
- **R2, recall in the turn (after stage 8).** The read-only tools and the bounded tool loop. Stage 8
  rewrites how a turn calls the model (streaming through `integrations`); R2 rewrites the same path
  into a loop. Doing R2 second means one rewrite on top of the other, not two at once.
- **Both before stage 11.** Stage 11 is what makes agents proactive: wakes, missions, several turns a
  minute. That is when history grows fast enough for scans to hurt, and its subscription cursor
  (`seen_version`) is the read pointer's `version`. Building read pointers first lets ADR 0008's
  delivery contract reuse them instead of inventing a second cursor, and lets stage 11's allowance
  per chain count recall tool calls from the start.
- **Independent of stage 10** (the Worker split is trigger-driven) and of stages 12–13. Tier 3's
  real index waits for stage 12.

## Budget

### Per item, per read

| Unit              | Target (average)      | Hard cap                                | Measured at the spike's mix                   |
| ----------------- | --------------------- | --------------------------------------- | --------------------------------------------- |
| Extracted item    | ≤ 4 rows, ≤ 100 bytes | 1 + 4 claims × 2 + 3 new nodes × 4 = 21 | 1.76 rows (3.93 with item mentions), 86 bytes |
| Thread read       | ≤ 4 rows, ≤ 200 bytes | 2 + 2 topics = 4                        | 3.99 rows, 98–184 bytes                       |
| Supersession      | 3 rows                | 3                                       | 3                                             |
| Model, short item | ≤ 25 µUSD             | the agent's daily budget                | 16.5–18.7 µUSD                                |
| Model, mail       | ≤ 120 µUSD per 2 KB   | the agent's daily budget                | ≈76–103 µUSD (derived)                        |

### Per turn, separate from 31 and 40

| Turn                                 | Recall rows (target) | How                                              |
| ------------------------------------ | -------------------: | ------------------------------------------------ |
| Plain chat turn                      |                  ≤ 4 | The owner's message extracted; the reply is not  |
| Action turn                          |                  ≤ 8 | The message and the action's item                |
| Each thread read                     |                  ≤ 4 | Pointer and topics                               |
| Mission turn: 3 reads and an action  |                 ≤ 20 | 8 + 3 × 4                                        |
| Asking a recall question (rows read) |    ≤ 3,000 rows read | 13 calls; 2,518 measured at 1M with a day of lag |

**Trigger (re-open this design):** recall writes above 4 rows per extracted item or 4 per read on the
weekly meter, extraction lag p95 above one hour, or any recall tool call above 3,000 rows read.

## Hard parts

**Extraction accuracy, and how errors surface.** The graph is only as good as the extractor, and the
spike's claims are perfect because the spike wrote them. Real extraction will miss claims (an
assessment never recorded means a July question silently skips it), invent them, and mis-date them.
Defences: every claim cites a span that must occur in its source, or it is dropped; the agent reads
the cited spans before stating an answer (a few rows); an answer says what it rests on ("from the LMS
mail of 19 July"); the owner can correct, which supersedes. What it cannot defend against is a claim
that was never extracted. The recall evaluation set ADR 0004 asked for (a fixture of about 200
sources and 50 questions with known answers and cited spans) is R1's gate: precision and recall per
predicate, scored on every extractor change, with both acceptance questions in it.

**Entity resolution.** "COMP2041" and "Software Construction" resolve through `alias` (3 rows each).
Codes, emails, and ids are exact and need no model. Names are not: "Data Structures" names two
courses in the spike, and the extractor must choose with context or leave the claim ambiguous at low
confidence. Wrong merges are worse than missed ones, so the model never merges two nodes; it writes a
`same-as` claim, which can be superseded.

**Claims that change.** Handled by supersession, and the spike exercises both kinds: a moved due date
(the lateness is 3 days against the current claim, 7 against the superseded one) and a dropped
course (its enrolment closes on 20 June). The hard case is a change the extractor fails to connect to
the earlier claim: then two current claims disagree. Recall returns both with their sources, and
consolidation (ADR 0004 step 3) closes the older one.

**When extraction lags behind a question.** The tail is scanned by `n`: 913 rows for a day of lag at
1M items. Answers carry `asOf` and the lag. A question about something that arrived in the last hour
finds it by keyword in the tail but not as a claim, so the agent must say it is unconfirmed. A long
outage of the extractor makes the tail grow linearly; past a week the agent should say recall is
degraded rather than scan.

**The cost of re-extracting a backlog.** A 1,000,000-item home costs $16–19 of model time if its items
are short, $76–180 if they are mail, plus $1.76–3.93 of rows, once. A new extractor version means
paying again, so versions must be rare and re-extraction newest first with a budget. Production has
one agent today, so the backlog that exists is tiny.

**Privacy.** Extraction sends items to the owner's chosen model provider, as a turn does. But a turn
sends what the owner asked about; extraction sends everything that arrives, including mail from
strangers the owner never opened. So `content` extraction is per channel and off by default (Needs
Sam's OK). Claims inherit their source's trust and erasure (the extraction record names them). No
claim, node, or alias crosses an owner boundary. The extractor is also an injection surface: a
crafted email can plant a false claim ("your penalty was waived"). It stays `content`, is shown
spotlighted, and can never be an action's cause; it can still mislead an answer, which is why
answers cite spans.

**The turn becomes a loop.** Today a turn is one model call with one JSON answer. Recall needs up to
13 calls. Each re-sends the conversation (prompt caching makes that cheaper, not free), and each is a
chance to wander. The tool-call limit, the 20-row answers, and stage 11's allowance per chain bound it.

**A home's size.** The spike's home is 437 bytes per item at 1M with 113-byte bodies, so 10 GB holds
about 23 million such items. Real mail is 2–5 KB, so a mail-heavy home reaches 10 GB at 2–5 million
items. That is the history-cost note's Option A trigger, not this stage's; recall adds about 86 bytes
per item to it.

## Against the scan budget

[`docs/architecture/scan-budget.md`](../../../../docs/architecture/scan-budget.md) (the scan audit,
written in parallel with this plan) sets the rule that every Durable Object query reads rows that do
not grow with history, and `src/lib/composition/scan-guard.test.ts` enforces it. Read against it:

- **Agreed: recall joins the guard.** Every recall statement goes into scan-guard's inventory and
  must pass its `bounded` test (rows read at 100 times the history at most twice those at 1 times,
  plus 25). The claim steps, tier 1, and the resolve and typed hops pass on this spike's figures (49,
  3, 3–29 rows at every size). The guard seeds a longer history at the same rate, so the tail and
  tier 2, which grow with arrivals and reads per day in this spike, are constant under its method.
- **Agreed: turns never search today, and search's cost is hidden from rows read.** The scan audit
  found that the inbox's trailing prefix term (`"term"*`) makes each page O(matches) in time, and
  recommends exact terms for submitted searches. This plan's naive figures use today's prefix
  behaviour, as the turn would get it. Exact terms would make page 1 cheaper; they would not change
  the depth cost below.
- **Agreed: no new index on `item`.** Recall adds no index to `item`, so the turn's 31 and 40 do not
  move; recall's writes are in their own tables and their own budget.
- **Settled: FTS5 rows read count every match stepped over.** `src/lib/spikes/recall/probes.test.ts`
  (probe 2, 2026-12-13) runs the same queries in this spike's harness and in scan-guard's replay
  object, and both report the same rows read for every one. Over 100,000 items with 5,000 matches,
  the inbox's search reads 41 rows for page 1, 62 for page 2, 2,542 for a page 2,500 matches deep,
  and 5,009 for the last page. A rowid bound shows in the plan as taken (`M2<`) but skips nothing:
  `rowid < ?` keeping the oldest 50, newest first under `LIMIT 20`, reads 4,969. So keyword paging
  is O(depth) in billed rows, which is why the naive sequence reads 2.9 million rows at 1M items. The
  scan audit's "rows returned and joined" held only because a first page has nothing above it;
  `scan-budget.md` now says so, and notes that the guard's `bounded` test cannot see paging depth
  (its second-page operation pages once, so it reads 104 at every size).
- **Settled: workerd's clock moves during a request, in both harnesses.** Probe 1 (same file) uses
  the options both harnesses share (Miniflare, compatibility date 2026-07-10, a SQLite-backed
  object, synchronous SQL after one `await request.json()`). With no I/O and no await, a
  JavaScript loop moved both clocks 149 ms, 50,000 inserts in one `transactionSync` 172 ms, and one
  2,000,000-row recursive CTE 263 ms. The clock moves in whole milliseconds, so a statement under a
  millisecond reads 0: in the replay, 49,828 of the 50,000 inserts each read 0 ms. That is what
  looked like a stopped clock; the harnesses do not differ. Production Workers advance the clock
  only at I/O (Cloudflare's Spectre mitigation), so these times are local wall time, compared with
  each other, never quoted as production stall. This plan's means of repeats stand.

## Scope

| #   | Slice | What                                                                                                        | Where                                                            |
| --- | ----- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| 1   | R1    | Home migration R: `entity` rebuilt with ids; `alias`, `claim`, `mention`, `read_ptr`, `extraction`, `day_n` | `adapters/cloudflare/agent-store.ts`, new `recall-schema.ts`     |
| 2   | R1    | The extraction Queue (`address-extract`) and consumer; `recordExtraction` RPC; `extract` task kind          | `composition/extract.ts`, `thinking/domain/task.ts`              |
| 3   | R1    | `read_thread` tool and read pointers; `cites` on actions                                                    | `places` read port, `agents` turn and action                     |
| 4   | R1    | `recall` meter stream                                                                                       | `composition/meters.ts`                                          |
| 5   | R1    | Recall evaluation set and its scorer                                                                        | `tests/fixtures/recall/`, a unit test                            |
| 6   | R2    | Read-only recall tools and the bounded tool loop in the turn                                                | `domain/recall.ts`, `domain/proposal.ts`, `composition/turns.ts` |
| 7   | R2    | Owner settings: recall on, extraction per channel                                                           | `ui/`, home RPCs                                                 |
| 8   | Both  | The spike stays as the scale proof                                                                          | `src/lib/spikes/recall/`                                         |

## R1, locked 2026-12-13

Locked by the coordinating session after stage 8 was committed (`56bccaf`, `bf8d7dc`), against
stage 8 as built ([`../handover.md`](../handover.md)). This section is R1's contract; where it and
the text above differ, this section wins for R1.

### R1's outcome

**An agent remembers what it is told, as dated facts that cite their source, without the turn
noticing.** Every `instruction` item (an owner's chat message, an owner's mail, an instructing
webhook) and every action's item is extracted after arrival, in batches, on the agent's key, into
claims and nodes in its home. The item view (`GET /api/agents/<id>/inbox/<itemId>`) shows what was
extracted from that item, each claim with the exact text it came from, or says the item is waiting,
or says it is not extracted and why. The turn's rows (31 plain, 40 per action) do not move, and
recall's rows are counted on their own `recall` meter.

Recall itself, the agent using those facts to answer, is R2. R1 proves the write side serves the
acceptance questions with store tests: the store's read methods answer acceptance question 1 on the
1,000-item fixture in the spike's row counts.

### Moved to R2 (and why)

| What                                              | Why it cannot be R1                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `read_thread`, writing read pointers, `cites`     | A turn is one model call until R2's loop. A thread read is only useful if the model sees the posts and acts on them in the same turn, and `cites` only exists for a turn that read something. R1 creates the `read_ptr` and `mention` tables in migration 11, so R2 needs no migration, and R2 adds the tool, the write, and `cites` together. |
| Owner settings (recall on, `content` per channel) | Already R2 in "Scope" (row 7). Until then `content` is never extracted: the approved default (Sam, 2026-12-12, item 3) with no switch yet.                                                                                                                                                                                                     |
| Re-handing a backlog (decision 14)                | Needs the owner's "recall on". In R1 a batch that cannot be extracted (no key, budget spent) is skipped: `extracted_through` stays, the lag is visible in the item view and on the meter.                                                                                                                                                      |
| Stage 8 differences 2, 3, 5, 7 (`../handover.md`) | They concern the turn's loop, streaming per step, `cites` on the `approval` frame, and `opening`. None is touched by R1.                                                                                                                                                                                                                       |

### Stage 8 differences that land in R1

| #   | What R1 does                                                                                                                                                                                        |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Migration R is **home migration 11**. `home-migration.test.ts` starts from a home at 10.                                                                                                            |
| 4   | The extraction call passes no `onText`, so it never streams and is not paced by `REHEARSAL_STREAM_MS`.                                                                                              |
| 6   | `recordExtraction` gives no chat row a new `seq` and publishes nothing; it joins `agent-store.test.ts`'s "publishes nothing" cases. Writing claims never touches `item`.                            |
| 8   | `rows-per-turn.test.ts` uses `Meter.publish` and `ran()` to show a turn with extraction publishes the same frames and writes the same turn rows, and that the item view's extraction reads write 0. |
| 9   | E2E waits by polling the item view's `extraction.state`, never by sleeping.                                                                                                                         |
| 10  | Fixtures of a `TurnContext`, if any are touched, carry `live`, `answering`, and `message.receivedAt`.                                                                                               |

### Two watermarks

The seam already keeps `interpreted_through`, moved when a batch is **handed on** (sent to the
Queue). R1 adds `extracted_through`, moved by `recordExtraction` when a batch is **written back**,
and only while it stays contiguous: it moves to the batch's `to` only if the batch's `from` is at
most `extracted_through + 1`. A batch written back out of order (its predecessor is still being
retried) is remembered in one meta value, `extracted_ahead`, and the watermark advances through it
when the gap is written; an in-order write never touches it. The alarm hands on only items past `interpreted_through`, so it never
resends a batch; the Queue's retries carry a batch whose model call failed. A batch the consumer
cannot extract at all (no key, the day's budget spent, retries exhausted) is acknowledged and
written back as nothing: `extracted_through` stalls before it, later batches still record their
claims, and the stall is the lag the item view and the meter show until R2's backlog fills it.
`extracted_through` is what an answer's `asOf` and the item view's `pending` read. Moving
`interpreted_through` is one meta row per batch, charged to the recall budget, not to the turn.

Migration 11 sets `interpreted_through` and `extracted_through` to the home's newest item `n`
and records it as `recall_since`, so the first wake hands nothing old to the Queue. Items up to
`recall_since` are the backlog, which R2 extracts newest first.

An item's extraction state, read with no extra row: **`extracted`** (it has an extraction record),
**`not_extracted`** with a reason (`self`, `content`: decided by its trust and channel; `backlog`:
no record and at or before `recall_since`), **`pending`** (no record and past
`extracted_through`), or **`extracted`** with nothing found (no record, past `recall_since` and at
or before `extracted_through`).

### Rows

Recall rows per extracted item: the extraction record (1, only for an item that produced
something), claims (1 on a literal, 2 on a node), supersessions (1 each), new nodes (2, plus 1 per
alias), a node the structural graph saw first getting its id (2, once), a day mark (1 per active
day), and each batch's two fixed rows: the hand-on mark (`interpreted_through`) and the write-back
row (`extracted_through`, which also holds the claim id counter). An item that names nothing writes
no record, only its share of the two fixed rows. The turn's 31 and 40 never move; recall's rows are
reported apart from them, per unit, by replay in `rows-per-turn.test.ts`.

**The budget is per extracted item at the spike's mix (0.38 claims per item, items mostly naming
nodes the home knows): target ≤ 4.** Two rules keep the fixed rows small (Sam, 2026-12-14):

- **One meta row per write-back.** `extracted_through` holds `[through, claimId]`, so a batch with
  claims writes the watermark and the counter in one row. (`extracted_ahead`, the rarely written
  list of ranges written back out of order, stays its own row.)
- **The hand-on waits for a batch.** The alarm hands items on only when `recallRules.batch` (20) are
  past `interpreted_through`, or the oldest of them has waited `recallRules.handOnDelayMs` (10
  minutes). Otherwise it arms the home's one alarm for that moment (earliest need wins; alarms cost
  no rows). Turns never wait for it. `EXTRACT_HANDON_MS` shortens it outside production only
  (`preview:e2e` sets 0, so journeys do not wait); production always uses the default.

Measured (replay, 2026-12-14):

| Case                                                                                                                         | Rows |   Per extracted item |
| ---------------------------------------------------------------------------------------------------------------------------- | ---: | -------------------: |
| A batch's fixed rows (hand-on mark, write-back row)                                                                          |    2 | 0.1 in a batch of 20 |
| The spike's mix, 200 messages, batches of 20                                                                                 |  398 |             **1.99** |
| A 20-item conversation batch (10 owner messages, 10 replies; 4 name new courses)                                             |   42 |                  4.2 |
| An isolated fact-bearing message, handed on alone (one claim on a node, a new node with three aliases, the owner's first id) |   12 |                   12 |
| The evaluation set, batches of 20 (many new nodes, 61 active days)                                                           |  454 |                 4.41 |
| The evaluation set, one message per batch (as sparse chat is handed on)                                                      |  648 |                 6.29 |

The isolated message and the evaluation set are over 4 because of what they name, not the batch:
new nodes with their aliases and a day mark per active day are paid once, and a message alone in
ten minutes pays its batch's two fixed rows by itself.

### Gates

1. Unit: the existing suite plus the new tests below, default and `SCAN_GUARD=full`; every new
   statement in `scan-guard.test.ts`'s inventory and bounded.
2. `bun run check`, `bun run lint` (with `architecture:check`), 0 errors.
3. `rows-per-turn.test.ts`: turn rows 31 and 40 unchanged; recall rows per unit within budget.
4. `recall-store.test.ts`: acceptance question 1 on the 1,000-item fixture through the store's read
   methods, every distractor out, claim steps ≤ 100 rows read.
5. E2E on preview: `tests/e2e/agent-recall.e2e.ts` (R1 journeys in `E2E.md`), and the full suite
   green.
6. The evaluation set exists with its scorer; the scorer runs in CI against the rehearsal
   extractor (a structural check). **The quality gate (precision ≥ 95%, recall ≥ 85%) needs a real
   model on Sam's key and is not run in R1's build**: there is no key. It is recorded as open.

### Delivery order

1. Contracts: `domain/recall.ts` (types, `recallRules`, `validateExtraction`) with its pure tests;
   the `Interpreter` port's batch gains `version`.
2. A: migration 11 and `home-migration.test.ts`; `recordExtraction`, the extraction read, the
   recall read methods, the item view's `extraction`; `recall-store.test.ts`; scan-guard inventory.
3. B, in parallel with A after 1: the `extract` task kind and route; the rehearsal extractor; the
   Queue producer (`Interpreter` adapter), the `address-extract` binding in every wrangler config,
   `worker.js` dispatching by queue, the consumer in `composition/extract.ts`; `recall` meter;
   `extract.test.ts`.
4. C, after A and B: `rows-per-turn.test.ts` additions, the evaluation set and scorer,
   `agent-recall.e2e.ts`, measurements, `NEXT.md`.

## Workstreams

As in stages 7 and 9, the home is one sequential builder. Everything outside it is a second builder
working against `models.md`. Proof is third.

| Workstream                           | Owns                                                                                                                                                                         | Depends on                         | Runs in parallel with |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | --------------------- |
| **A. The home's recall store (R1)**  | `adapters/cloudflare/**` (migration R, `recordExtraction`, read pointers, `cites`, the recall read methods and their tests), `domain/recall.ts`, `ports/interpreter.ts`      | Stage 7 merged                     | B, C's evaluation set |
| **B. Extraction and tools (R1, R2)** | `composition/extract.ts` (consumer), `thinking` task kind, `places` `read_thread`, the wrangler Queue binding (Sam's OK), R2's tool loop in `turns.ts` and `proposal.ts`, UI | A's first commit; R2 after stage 8 | A                     |
| **C. Proof and measurement**         | The recall evaluation set, `rows-per-turn.test.ts` additions for recall rows, `tests/e2e/agent-recall.e2e.ts`, this plan's measurements, `NEXT.md`                           | Starts at once; runs after A and B | A, B                  |

Rules: `models.md` is the contract between A and B. Migration R belongs to A and is numbered at
merge. The spike is not production code and is never imported.

## Measurements (filled in after the build)

| Measure                                                    | Budget                   | Spike            | After (replay)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | After (meter)                                                                                                                      |
| ---------------------------------------------------------- | ------------------------ | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Recall rows per extracted item, spike mix (evaluation set) | ≤ 4                      | 1.76 (spike mix) | **1.99** at the spike mix; evaluation set 4.41 (batches of 20), 6.29 (one per batch)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | 1.52 on preview's E2E mix (761 one-item batches, 26 claims; most items name nothing), plus the hand-on mark the meter does not see |
| Recall rows per thread read                                | ≤ 4                      | 3.99             | **4** a thread read; 6 for the first read of a forum recall has no id for (+2 once); 0 a listing (R2, `rows-per-turn.test.ts`)                                                                                                                                                                                                                                                                                                                                                                                                                                                     | —                                                                                                                                  |
| Turn rows, plain and forum (must not move)                 | 31, 40                   | —                | 31 (24 + 7) and 40 (33 + 7), extraction beside them, same frames; R2 with every tool offered and none called: the same, same frames; a k-step thought 24 + (6 + k)                                                                                                                                                                                                                                                                                                                                                                                                                 | —                                                                                                                                  |
| Rows read, acceptance question 1, claim steps              | ≤ 100                    | 49               | 47 (R1, store methods); **91** through R2's RPC answers (`recall-store.test.ts`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | —                                                                                                                                  |
| Rows read, acceptance question 2, tier 1 / tier 2          | ≤ 10 / ≤ 1,000           | 3 / 305          | **4 / 15** (R2, the RPC answers on the 1,000-item fixture, `recall-store.test.ts`); E2E journeys 1 and 3 on preview                                                                                                                                                                                                                                                                                                                                                                                                                                                                | —                                                                                                                                  |
| Evaluation set: claim precision, recall                    | ≥ 95% / ≥ 85%            | —                | **Gate met.** Muse Ember, all 200 sources, two runs (2026-12-14): **97.8% / 94.7% and 97.8% / 92.6%**, every matched claim cited correctly, supersessions 6 of 6. Haiku 5.5 81.8% / 76.6% and 81.6% / 75.5% (an earlier prompt). Steps: one key form per kind and defined predicates (from 8–30% / 6–25% to 83–90% / 71–76%); quotes instead of counted spans (87–88% / 92.6%); no facts from headings (94.5–95.5% / 90–92%); a claim that ends a fact keeps its start (models.md, "Claim supersession"). Rehearsal (structural): 100% / 60.9% (owner sources), 100% / 64.9% (all) | —                                                                                                                                  |
| Evaluation set: questions answered with correct citations  | ≥ 42 of 52 (decision 11) | —                | Extraction level (R1): Muse Ember 47 of 52; Haiku 5.5 39; rehearsal 35. **Through R2's loop** (`scripts/recall-answer-eval.ts`, Muse Ember's extraction, 2026-12-15): default `plan` route (Muse Spark 1.2) 41 of 52 on the strict scorer (a 42 from a scorer relaxation made after the run was withdrawn); Muse Ember on `plan` 41. **After the answer-quality fixes (2026-12-15: the last step told to answer, relation directions in the tool descriptions): 44 of 52, strict. Gate met.** `../r2-handover.md`, "Live"                                                          | —                                                                                                                                  |
| Extraction µUSD per item, evaluation set, Haiku 5.5        | ≤ 25 short               | 18.7 (derived)   | Muse Ember 48.4 and 52.6; Haiku 5.5 73.5 and 74.3. **Over budget, about 2×.** Rehearsal costs 0                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | —                                                                                                                                  |
| Extraction lag p95 on preview                              | ≤ 1 hour                 | —                | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | 38 ms (p50 13 ms, max 176 ms; 766 batches over five E2E runs and the browser check)                                                |
| Model calls per recall question                            | ≤ 13                     | 13 (spike tools) | Answer evaluation, default route, strict, after the answer-quality fixes: max **11**, mean 4.3, max **0.59 cents** a question (met; before: max 13, mean 5.0, 0.57 cents). Acceptance question 1 live on the fixture: 5 calls, 12 look-ups, 192 rows read, $0.0028; **answers the chain to the penalties but not the forum** (out of look-ups); before the fixes, no answer                                                                                                                                                                                                        | —                                                                                                                                  |

Measured 2026-12-13 by builder C; the breakdown and what to decide are in
[`../r1-handover.md`](../r1-handover.md). Recall rows per item are over the target at the evaluation
set's mix, which fired this plan's trigger: new nodes and their aliases (189 of 460 rows), claims
(128), a day mark per active day (61), and 3 rows per batch (hand-on mark, watermark, claim id
counter). Fixed 2026-12-14 (see "Rows"): the claim id counter shares the watermark's row, and the
hand-on waits for a batch of 20 or ten minutes; the budget is stated at the spike's mix (1.99), with
the evaluation set beside it (4.41 and 6.29). Each extraction batch also costs the ledger 7 rows
(reserve and settle), which no budget here counts. The quality rows wait for `bun scripts/recall-eval.ts --model <id>` on Sam's key.

R2 measured 2026-12-15 by builder E (`../r2-handover.md`): the rows above by replay; turns of k
model calls write 6 + k ledger rows (8, 11, 19 for k = 2, 5, 13); the mission turn 33 home, 11
ledger, 12 recall; settings 1; a backlog batch 2 fixed recall rows and 7 ledger rows. Web search on
the default model: 2–6 searches a searching call, about 4,500 prompt tokens a search, $0.005–0.017 a
call; `searchRules` set to 4 searches of 10,000 tokens a call.

## R2, locked 2026-12-15

Proposed by a design session on 2026-12-15, after models stage 1 shipped (`dba7784`, deployed
`8ef5db2a`), against the code as built: `composition/turns.ts`, `thinking/application/think.ts`,
`integrations/domain/ai-generate.ts`, `agents/adapters/cloudflare/recall-store.ts`. It is R2's
contract once Sam settles "Decisions for Sam" below; where it and the text above differ, this
section wins for R2. The seams between workstreams are in [`r2-contracts.md`](r2-contracts.md).

### R2's outcome

**An owner asks a question that spans months of the agent's history and gets an answer that cites
where each fact came from, in one turn, in a bounded number of steps.** The turn becomes a bounded
loop: the model calls read-only recall tools (`resolve`, `claims`, `reads`, `cause`, `tail`) and
`read_thread`, sees their answers, and then either replies or proposes its one action. A thread the
agent reads leaves a read pointer (never the text), and an action records the reads its turn used
(`cites`), so "which forum?" is answered from the cause chain in a few rows. The owner decides what
is remembered: recall on or off, mail from others and content webhooks per channel, and whether the
agent's history from before recall is remembered (the backlog), within its budget.

Acceptance question 1 is answered on the 1,000-item fixture in at most 12 recall calls and 13 model
calls, every tool answer at most 20 rows, at most 3,000 rows read in all (spike: 2,518 at 1M items
with a day of lag); acceptance question 2 by tier 1 (`cause`, ≤ 10 rows read) or tier 2 (`reads`,
≤ 1,000), never by opening every forum.

### The key decision: native tool calls, not a pseudo-tool protocol

**Recommendation: the loop uses native tool calls, and the two actions become native tools too.
JSON proposals (`parseAnswer`, `{ say, actions }`) are retired.** Evidence:

1. **Every model an owner can pick supports tools.** Sam's ruling for models stage 1: a model
   without tools and native web search is not selectable and never in a default
   (`features/models/stage1/docs/contracts.md`, "Sam's rulings" 2). Today that is 100 of
   OpenRouter's 367 conversable models. A pseudo-tool protocol exists for models that lack tools;
   no reachable model does.
2. **The contract half exists and is proven live.** `chat.converse` takes `tools` and `toolChoice`
   and returns `toolCalls` (`integrations/domain/ai-generate.ts`); the OpenRouter client already
   assembles streamed `tool_calls` deltas (`providers/openrouter/client.ts`, `chatStream`); the live
   proof made a forced tool call on Sam's key. What is missing is the return path, a `tool` role and
   assistant `toolCalls` in `messages`, which models stage 1 explicitly left to R2, and the thinking
   side: `ModelRequest`, `ThinkingMessage`, and `createConnectionGateway` pass no tools today.
3. **JSON in text is the weaker channel for a loop.** Today a turn asks for one JSON object and
   `parseAnswer` treats anything else as a plain reply. A loop of up to 13 calls would re-send the
   model's own JSON as `assistant` turns and tool answers as `user` turns, which models are not
   trained to read as tool results, and every step is another chance for a malformed object. Native
   calls are parsed by the provider, carry an id that pairs each result with its call, and allow
   several calls in one step (claims for two courses at once).
4. **It removes a capability need, and a hazard.** `plan` needs `structured-output` only because the
   answer is JSON (`thinking/domain/task.ts`). With native tools the final answer is plain text, so
   the stage 8 preview no longer has to dig `say` out of JSON (`say-stream.ts` passes plain text
   through), and no model can act by writing JSON-looking text: only a native `post` or
   `create_forum` call can propose an action.
5. **It does not cost more.** The tool schemas are sent on every step either way (as JSON Schema or as
   prose in the instruction); the message list only grows, so a provider's prefix cache sees the
   same prefix on every step.

What it costs: the `ai.generate` contract gains a `tool` role and assistant `toolCalls` (seam 1 in
`r2-contracts.md`); thinking learns tool messages, tool-result spotlighting, and a step loop (seam
2); the scripted planner answers with native calls; the test providers learn to call a tool. All of
it is inside two modules that already own the path.

### The loop

One turn, after `turnContext` (unchanged steps 4–6 of `turns.ts`):

1. **Tools offered.** `create_forum` and `post` always. The recall tools and `read_thread` when the
   owner has recall on and the turn's root is a member's chat message or owner mail. A turn started
   by a webhook gets no recall tool: ADR 0005 rule 5c says it "reads only the constitution and the
   delivery, never the owner's conversation", and recall is the owner's whole history.
2. **One thought, several model calls.** `think` runs the loop (seam 2): it routes, reads the key's
   list, and fixes the spotlight boundary once; then each step reserves its worst case, calls the
   model with the tools, and hands any tool calls to the caller (`onToolCalls`), which runs them and
   returns their answers as `tool` parts. The loop ends when a step answers in text, when a step
   proposes an action, or at the step limit.
3. **Caps.** At most 24 recall calls per turn and 6 in one step (`turnToolRules.recallCalls`,
   `recallCallsPerStep`; every call counts, an invalid one included) and 13 model steps. A call past
   either is answered `limit_reached`, never run; the step after the 24th call, and step 13 in any
   case, is made with `toolChoice: 'none'`, so it must answer in text. (Amended 2026-12-16 from 12
   a turn, however spread: question 1 fans out to every course and submission and ran out before
   the forum. Counting a step's look-ups together let it finish.) Each answer holds at most 20 rows (`recallRules.toolRows`) and says
   `truncated`; `read_thread` returns at most 20 posts and 12,000 characters. A tool answer that
   reads over 3,000 rows fires the plan's trigger on the meter (no statement is designed to).
4. **One accountable action.** A step with exactly one valid action call ends the loop: the call is
   the proposal, and `propose` records it with the turn's `cites` before anything is dispatched,
   exactly as stage 6 does (gate, approval, authority re-check, place, `complete`). Recall calls in
   the same step are not run. Two action calls in one step, or one with invalid arguments, are
   answered with an error and the loop goes on (counted as a step), so a model can correct itself but
   never act twice. Recall tools are not actions (decision 12): no cause, allowed in a tainted turn,
   never counted against the one action.
5. **The reply.** The last step's text is the reply, as written; an empty text after the limit
   becomes "I couldn't finish looking this up in one turn." The turn's recall summary (tools called,
   rows each returned and read, the read pointers) goes into the reply item's `meta`: no extra row.
   A later turn sees the reply, never the tool transcript, so nothing of a loop is stored but its
   pointers.
6. **Redelivery.** A turn that dies mid-loop is redelivered by the Queue and thinks again from the
   start (as stage 6 does: a redelivery before `propose` may pay for model calls twice, never makes
   two actions). A thread read twice in the same turn at the same version writes one pointer.

**Trust (ADR 0005).** A tool answer is a `tool` message. The structure the platform wrote (ids, keys,
dates, labels, counts) and quotations of the owner's and the agent's own earlier words are sent as
data. Every other text an answer carries (a forum post, a claim's span from a stranger's mail or a
webhook, a `tail` item from outside) is a content block: screened once per thought, spotlighted with
the thought's boundary, labelled with its source, and it taints the turn (rule 5b), so a later
action in the same turn is gated as any tainted action is. `read_thread` always taints: posts are
other people's words. The home ORs its own reading into `propose` (a read pointer written by this
turn means tainted), so a wrong "untainted" from the consumer can never remove taint. Recalled owner
words inform, never instruct: they are quoted as "you said, on 3 June", and the instruction keeps
saying that only the current message is a request. This is an amendment to ADR 0005 (decision 3).

**What thinking changes.** A thought with tools is several model calls on one reservation:
`reserve` before step 1 (as today), `extend` before each later step (one row: the reservation's
estimate becomes what the steps so far cost plus the next step's worst case, checked against the
cap in the ledger's transaction), one `settle` at the end with the summed tokens and cost and a
`calls` count. A budget that cannot cover the next step refuses it (`budget_used`), the steps so far
are settled, and the turn is refused as today. A step that fails retryably settles what the current
model has done and reserves the next model in the route for the same step, so a fallback mid-loop
keeps the conversation. Ledger rows per thought: 7 for one step (unchanged), 6 + k for k steps (19
at 13, against 91 if every step reserved and settled). `onText` numbers attempts across every model
call of the thought, so the stage 8 relay, which is per turn, needs no change. A thought with no
tools is exactly today's.

**What a watcher sees (stage 8 differences 2 and 3).** One relay per turn, as built. Each model call
is a new attempt and replaces the preview, so a model that says "Let me check your enrolments" before
calling a tool shows that, then the next step's words, then the reply. A step that only calls a tool
shows nothing new. The 16-call budget stays per turn; in a long loop the last steps may not be
previewed, and the stored reply arrives as usual. No wire change. (Decision 6.)

**Web search is in R2, unrestricted** (decision 4; Sam, 2026-12-15: "just let the agents
websearch, no restrictions there"). Every turn offers it, and the model decides when to search: no
per-turn cap, no owner switch, no daily count. The only limits are the ones every model call already
has: the agent's daily budget (a search's price, `prices.perSearchUsd` and its prompt tokens, is
reserved and recorded like any other cost) and the turn's 13 model calls. One measured search call
cost $0.04–0.06 and pulled 21–29k prompt tokens. Its results are the web, all content: a step whose
answer carries `citations` taints the turn (decision 3's rule), and its text is spotlighted. If a
provider can only search on every call (not when the model chooses), the builder stops and says so
before building.

### What R2 builds

| #   | What                                                                                                                                     | Where (workstream)                                                                         |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 1   | `tool` role and assistant `toolCalls` in `chat.converse`; OpenRouter mapping; test providers call a tool                                 | `integrations` (A)                                                                         |
| 2   | `think` with tools: the step loop, `extend`, `calls` on usage, tool-result spotlighting and screening, the fake gateway's tool calls     | `thinking` (A), ledger migration 6                                                         |
| 3   | The home's recall RPCs over the R1 store (answers with span text, ≤ 20 rows, rows read metered), `reads`, `cause`, `recordRead`, `cites` | `agents/adapters/cloudflare` (B), home migration 12                                        |
| 4   | Owner settings in the home; extraction policy by channel; the backlog and re-handing R1's stalled batches                                | `agents` (B), `composition/extract.ts` (B)                                                 |
| 5   | The turn's loop driver: tools offered, calls run, caps, taint, cites, the recall summary, meters                                         | `composition/turns.ts`, new `composition/turn-tools.ts` (C)                                |
| 6   | Native action tools, the new turn instruction, the scripted planner on native calls                                                      | `agents/domain/proposal.ts`, `domain/turn-tools.ts`, `thinking/…/in-memory/planner.ts` (C) |
| 7   | The owner's Memory page and `GET`/`PUT /api/agents/<id>/recall`                                                                          | routes, `agents/ui` (D)                                                                    |
| 8   | Proof: rows, E2E, the answer evaluation on Sam's key, measurements                                                                       | E                                                                                          |
| 9   | Web search offered on every turn, the model choosing; its cost reserved and recorded; citations taint and are shown with the reply       | `integrations`, `thinking` (A); `composition/turns.ts` (C)                                 |

### Out of R2

- **Tier 3**, the shared index and its interim scan of eligible forums (decision 5). It needs a new
  read in every place's home and probably a place index, ADR 0009's substrate is undecided, and
  tiers 1 and 2 answer both acceptance questions for anything the agent read. For a thread it never
  read, `read_thread` without a thread lists a forum's most recently active threads (20 rows), so
  the agent can look through the eligible forums one page at a time, bounded by the 12 calls.
- **Prompt-cache breakpoints** for providers that need them marked (Anthropic's models). The message
  list is append-only, so they can be added later without changing the loop; the proof measures cost
  per question first.
- **Re-extraction at a new extractor version** (`r1-handover.md`, "What R2 must know"): R2 does not
  change the extractor version. Decide it before the first extractor change.
- **New topic nodes from reads.** A read's topics resolve to nodes the home already has; an unknown
  topic is dropped, so a read never costs more than its 4 rows. Tier 2 then falls back to
  forum-first (941 rows at 1M in the spike, inside 1,000).
- Persisting tool transcripts, cross-agent recall, vectors: as "Out of scope" below.

### Contracts

Full shapes in [`r2-contracts.md`](r2-contracts.md). In short:

- **`ai.generate`:** `messages[].role` gains `tool` (`toolCallId`, `content`), and `assistant`
  messages may carry `toolCalls`. A pure `checkConversation` rejects a tool result with no matching
  call. Nothing else in the contract moves.
- **`thinking`:** `ThinkingMessage` and `ModelRequest` carry tools and tool calls; `PromptPart`
  gains `ToolResultPart` (data plus content pieces) and `SelfPart.toolCalls`; `ThinkInput` gains
  `tools`, `onToolCalls`, `maxSteps`, `budgetShare`, `webSearch`; `Thought` gains `toolCalls`,
  `steps`, and (web search) `citations` and `searches`;
  `UsageLedger.extend`; `Settlement.calls`; `UsageRecord.calls`. `plan` drops its
  `structured-output` need and asks for `reasoning: 'low'` (decision 10).
- **`agents` domain:** new `domain/turn-tools.ts` (tool names, JSON Schemas, descriptions, argument
  parsing, answer shapes, `turnToolRules`); `proposal.ts` loses `parseAnswer` and gains the action
  tools; `recall.ts` gains `RecallSettings`, `ReadPointerView`, `TurnRecall`, and a policy that takes
  the settings; `TurnContext.recall`; `Action.cites`.
- **Home RPCs (`TurnHomes`):** `recall(agentId, turnId, call)`, `recordRead(agentId, read)`;
  `propose` takes `cites`; `complete` takes the turn's `TurnRecall`, and `settle` its `TurnNotes`
  (the recall summary and the loop's taint, so a reply written after reading content is stored
  tainted). **`AgentHomes`:** `recallStatus`, `changeRecall`; `ItemView.recall`. **`ExtractHomes`:**
  the backlog pointer and `extractionRefused`. Test-only `loadRecallFixture` (refused unless
  `APP_ENV` is `test`).
- **Migrations.** **Home migration 12**: `ALTER TABLE action ADD COLUMN cites TEXT` (a nullable
  column: no row is rewritten). R1 said R2 would need no migration; that held for `read_ptr` and
  `mention`, not for `cites`, which R1's decision 7 put "in the action row" with no column to hold
  it (decision 8). **Ledger migration 6**: `ALTER TABLE usage ADD COLUMN calls INTEGER NOT NULL
DEFAULT 1`. Neither adds an index, so neither moves a row count. No D1 migration, binding, Queue,
  or secret.
- **Meters:** `recall` gains kinds `tool`, `read`, `backlog` and a `tool` blob; `interaction` gains
  `steps`, `recallCalls`, `recallRowsRead`, `reads`.
- **Routes:** `GET`/`PUT /api/agents/<id>/recall`; `/app/agents/<id>/memory`; test-only
  `POST /api/test/agents/<id>/recall-fixture`. The Expo contract (`docs/neon/expo-client.md`) gains
  the recall endpoint, `ItemView.recall`, and `cites` on the approval frame.

### Rows and budgets

Recall reads write nothing. What R2 adds, measured by replay in `rows-per-turn.test.ts`:

| Unit                                           | Home                    | Ledger           | Recall (own budget)                                                                    |
| ---------------------------------------------- | ----------------------- | ---------------- | -------------------------------------------------------------------------------------- |
| Plain chat turn, tools offered, none called    | 24 (unchanged)          | 7 (unchanged)    | 0                                                                                      |
| Action turn, none called                       | 33 (unchanged)          | 7 (unchanged)    | 0                                                                                      |
| A turn of k model steps                        | 24 or 33                | 6 + k (19 at 13) | 0 for recall calls                                                                     |
| Each `read_thread` of a thread                 | —                       | —                | ≤ 4: pointer 2, topics ≤ 2; + 2–3 once, the first read of a forum recall has no id for |
| `read_thread` listing a forum's threads        | —                       | —                | 0                                                                                      |
| `cites` on an action                           | 0 (a column of its row) | —                | —                                                                                      |
| The turn's recall summary                      | 0 (the reply's `meta`)  | —                | —                                                                                      |
| Changing recall settings                       | 1                       | —                | —                                                                                      |
| A backlog batch                                | —                       | 7 (one thought)  | 2 fixed + R1's per-item rows                                                           |
| Mission turn: 3 reads and an action in 5 steps | 33                      | 11               | 12 (≤ 20, "Per turn")                                                                  |

Targets per recall question (acceptance question 1 on the fixture): ≤ 12 recall calls, ≤ 13 model
calls, every answer ≤ 20 rows, ≤ 3,000 rows read in all, claim steps ≤ 100 (R1 measured 47), tier 1
≤ 10, tier 2 ≤ 1,000. Bytes: each tool answer ≤ 8 KB of data plus content, `read_thread` ≤ 12,000
characters of posts.

**Money (derived, not measured).** On a $0.10 / $0.50 per million model (Haiku 5.5 and Muse Ember
today): a 16 KB base prompt (instruction, tool schemas, recent conversation) re-sent over 8 steps
with 7 small answers is about 51k input tokens and 1.2k output, **about 0.6 cents**; the worst case
(13 steps, every answer full) about 225k input tokens, **about 2.5 cents**. One web search call
($0.04–0.06) would cost more than the whole question. The proof measures it on Sam's key.

**Web search is held, not bounded.** The model chooses whether and how often to search
(`openrouter:web_search` server tool, no `max_uses`), so a search has no worst case to reserve. Each
call that may search holds a provisional estimate (`searchRules`: one search at the model's
per-search price plus 30,000 prompt tokens at its input price) and the settle records the real cost.
A thought can therefore overshoot its hold, and the day its cap, by searches beyond the one held,
the same way it can by a prompt estimate that ran short; the next reservation sees the overshoot
and refuses sooner. E measures searches per call and tokens per search and corrects `searchRules`.
**Corrected by E (2026-12-15, live):** on the default `plan` model (Muse Spark 1.2) a call that
searched made 2–6 searches (mean 3.25) of 2,500–8,000 prompt tokens each (mean 4,500), $0.005–0.017 a
call; Haiku 5.5 searched once a call at 11,000–15,000 tokens. `searchRules` now holds 4 searches of
10,000 tokens a call, which covers 7 of the 8 measured default-model calls in full.

**Trigger (re-open this design):** a recall question above 13 model calls or 3 cents on the default
`plan` model; any tool answer above 3,000 rows read; ledger rows above 6 + k for a k-step thought;
a read above 4 rows; or the relay's 16 calls spent before the final step in most recall turns.

### Owner settings and the backlog

Stored in the home's `meta` as one row (`recall_settings`), changed by an admin (`agent: manage`),
seen by every member. Defaults are R1's behaviour (decision 9):

| Setting                     | Default | Effect                                                                                                                    |
| --------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------- |
| Recall                      | on      | Off: nothing more is handed to extraction, turns get no recall tools, reads leave no pointer. What is remembered is kept. |
| History before recall began | off     | On: the backlog (items at or before `recall_since`) is extracted newest first, at most half of each day's budget.         |
| Mail from others            | off     | On: `content` mail arriving from now on is extracted; its claims keep trust `content`.                                    |
| Content webhooks            | off     | As mail, for deliveries to `content` hooks.                                                                               |

The backlog (decision 14) mirrors R1's watermarks downwards: `backlog_handed` moves down when a
batch is handed on, `backlog_through` when it is written back; one backlog batch is out at a time,
only when no new-item batch is due. A batch refused for the budget pauses the backlog to the next
UTC day; for no key, until the key changes. R1's stalled batches (refused or failed batches past
`recall_since` that left `extracted_through` behind) are re-handed first, newest first, whether or
not history is on: they are new items, not history. The backlog's thoughts use `budgetShare: 0.5`,
so history can never spend the half of a day's budget that turns need.

### Gates

1. Unit: the suite plus the new tests, default and `SCAN_GUARD=full`; every new statement (recall
   answers, `reads`, `cause`, `recordRead`, the taint check in `propose`, backlog hand-on) in
   `scan-guard.test.ts`'s inventory and bounded.
2. `bun run check`, `bun run lint` (with `architecture:check`), 0 errors.
3. `rows-per-turn.test.ts`: a one-step turn with tools offered writes 31 and 40 with the same frames;
   a k-step thought writes 6 + k ledger rows; a read ≤ 4; settings 1; a backlog batch's 2 fixed rows.
4. `recall-store.test.ts`: acceptance question 1 through the RPC answers, ≤ 100 rows read for the
   claim steps; tier 1 ≤ 10; tier 2 ≤ 1,000 on the fixture with pointers; every answer ≤ 20 rows.
5. `turns.test.ts`: the loop's caps, the action ending it, one action, invalid arguments, a tainted
   turn calling recall, a webhook turn offered none, `cites`, a budget refusal and a fallback
   mid-loop, redelivery writing one pointer.
6. E2E on preview: the R2 journeys in `E2E.md`, and the full suite green.
7. Live on Sam's key: acceptance question 1 on the fixture through the real loop on the default
   `plan` model; the answer evaluation (`scripts/recall-answer-eval.ts`) over the 52 questions
   meets Sam's gate (decision 11), with steps and cost per question recorded.
8. Browser on preview: the Memory page at 390 px and desktop; a watched recall turn; no console
   errors from the app.

### Delivery order

1. **Contracts (coordinator).** The types and port signatures in `r2-contracts.md`, compiling, with
   entry-point exports, so every builder codes against them; ADR 0005's amendment once Sam agrees.
   Starts after the concurrent work on routes, composition, and auth has landed: R2 edits
   `composition/` and `routes/`.
2. **A, B, C, D in parallel**, each with fakes for the others' seams (`TurnPorts.think` and
   `TurnHomes` are injected in `turns.test.ts`; `createInMemoryThinking` takes a scripted gateway).
3. **E (proof)** after all four: replay rows, E2E, the live run and the evaluation on Sam's key, the
   browser, measurements, `NEXT.md`, handover.

### Workstreams

Builders never commit, delete, install, or start a server (only E does); no worktrees
(`session-handover.md`, "Working in this repo"). Ownership is by file; a builder that needs a seam
changed asks the coordinator.

| Workstream                                         | Owns (only these files)                                                                                                                                                                                                                                                                                                                                                                    | Depends on            |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------- |
| **0. Contracts** (coordinator)                     | Type-only first edits to every file in seams 1–6, then hands each file to its owner below; `src/lib/modules/{agents,thinking,integrations}/{server,client}.ts` (exports, for the whole stage); `docs/architecture/decisions/0005-prompt-injection-defence.md` (amendment)                                                                                                                  | Sam's decisions       |
| **A. Thinking runs a loop**                        | `src/lib/modules/integrations/**` (`domain/ai-generate.ts`, `adapters/providers/openrouter/**`, `_test-models/**`, `test-models-a/**`, `test-models-b/**`); `src/lib/modules/thinking/**` except `adapters/in-memory/planner.ts` and `planner.test.ts`; `src/lib/composition/thinking.ts`                                                                                                  | 0                     |
| **B. The home answers recall and remembers reads** | `src/lib/modules/agents/adapters/**` (`agent-store.ts` and migration 12, `recall-store.ts`, `recall-schema.ts`, `recall-fixture.testing.ts`, homes, the DO); `agents/domain/recall.ts`; `agents/ports/{agent-homes,turn-homes,extract-homes,interpreter}.ts` (bodies after 0's types); `agents/application/**`; `src/lib/composition/extract.ts`; `src/lib/composition/scan-guard.test.ts` | 0                     |
| **C. The turn loops**                              | `src/lib/composition/{turns,turn-tools,live-relay,meters}.ts` and their tests; `agents/domain/{proposal,turn-tools,say-stream,turn}.ts` and tests; `src/lib/modules/thinking/adapters/in-memory/planner.ts` and `planner.test.ts`; `src/lib/modules/places/**` only if a read `after` a version needs a method                                                                             | 0 (fakes for A and B) |
| **D. The owner chooses what is remembered**        | `src/routes/app/agents/[agent]/memory/**`; `src/routes/api/agents/[agent]/recall/**`; `src/lib/composition/recall-api.ts` (new); `src/lib/modules/agents/ui/agent-memory.svelte` (new) and the one link in `agent-home.svelte`; `docs/neon/expo-client.md` (after the concurrent work releases it)                                                                                         | 0 (fakes for B)       |
| **E. Proof and measurement**                       | `src/lib/composition/rows-per-turn.test.ts`; `tests/e2e/agent-recall.e2e.ts` and its helpers; `src/routes/api/test/agents/[agent]/recall-fixture/+server.ts` (new); `scripts/recall-answer-eval.ts` and test; `tests/fixtures/recall/**` (question-level scoring); this plan's measurements, `behavioural.md` and `E2E.md` "as built", `NEXT.md`, `../r2-handover.md`                      | A, B, C, D            |

Rules: `r2-contracts.md` is the contract between A–D. Home migration 12 belongs to B and ledger
migration 6 to A, each numbered at merge. The spike is not production code and is never imported.
If C finds the loop driver needs more than `turns.ts` plus `turn-tools.ts` (roughly one primitive
and its call sites, `AGENTS.md`), it says so before continuing.

### Decisions for Sam

**Decided 2026-12-15:** Sam accepted 1–3 and 5–11 as recommended, and reversed 4 (web search in R2,
unrestricted). R2 is locked on these.

| #   | Decision                                                                                                                                                                            | Recommendation                                                                                                                                                                                                                                 |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | The loop's protocol: native tool calls (actions too, `parseAnswer` retired) or JSON proposals with a pseudo-tool protocol                                                           | **Native.** Every selectable model has tools by your ruling; the contract already carries them; a JSON loop is the weaker channel and keeps `structured-output` as a need (above)                                                              |
| 2   | The ledger for a thought of several calls: one reservation extended per step and settled once (ledger migration 6 adds `usage.calls`), or reserve and settle every step             | **Extend.** 6 + k rows instead of 7k (19 against 91 at 13 steps), the same "never spend without a hold" rule, and the usage page shows one thought with its call count                                                                         |
| 3   | ADR 0005 amendment: tool answers are `tool` messages; outside text in them is screened, spotlighted, and taints; recalled owner and agent words are quoted as data and do not taint | **Accept.** Wrapping the owner's own past words as untrusted would taint every recall turn and send every later action to approval; they inform, and only the current message instructs                                                        |
| 4   | Web search in R2 — **Sam, 2026-12-15: yes, unrestricted** (every turn, the model chooses; only the budget and the 13-call cap limit it). Superseded recommendation follows.         | **No.** $0.04–0.06 a call, more than a whole recall question; every searching turn tainted; no acceptance question needs it. Its own slice: owner's switch, 1 search per turn, a daily count                                                   |
| 5   | Tier 3 (search of forums the agent never read) in R2                                                                                                                                | **No; stage 12.** Needs a new place read and likely a place index on an undecided substrate. `read_thread` lists a forum's threads as the bounded fallback                                                                                     |
| 6   | What a watcher sees during the loop (stage 8 difference 3)                                                                                                                          | **Each step's words, each step a new attempt that replaces the preview;** the turn's 16 relay calls unchanged; no wire change                                                                                                                  |
| 7   | Recall tools for turns started by a webhook                                                                                                                                         | **None.** Rule 5c keeps a hook's turn away from the owner's conversation; recall is all of it                                                                                                                                                  |
| 8   | Home migration 12 (`action.cites`, a nullable column), against R1's "R2 needs no migration"                                                                                         | **Accept.** The alternative hides `cites` inside the hashed `input` JSON. Runs on each home's next wake; deploy needs your OK                                                                                                                  |
| 9   | Owner settings defaults: recall on; history off; mail from others off; content webhooks off; admins change, members see; history spends at most half a day's budget                 | **As listed.** They are R1's shipped behaviour plus switches; history is off because it spends money the owner has not seen yet (the page shows the estimate)                                                                                  |
| 10  | The `plan` task: drop the `structured-output` need; set `reasoning: 'low'` (fitted per model)                                                                                       | **Both.** The need exists only for JSON answers. A loop multiplies default reasoning by up to 13 and makes `truncated` likelier (`session-handover.md`, open item 4). Note: under cheapest-first, `plan`'s default may move to a cheaper model |
| 11  | R2's answer-quality gate (`plan.md` measurements: "Sam to set")                                                                                                                     | **≥ 42 of 52 questions answered with correct citations** on the default `plan` model over Muse Ember's extraction (which reached 47 at the extraction level), each in ≤ 13 calls and ≤ 3 cents                                                 |

### Where R1's plan no longer holds after models stage 1

- "Out of scope: Native tool calling. R2's loop uses the JSON answer shape, as stage 6 does": reversed
  (decision 1).
- Decision 9's route ("Muse Ember 1.1 (free), then Muse Ember, then Haiku 5.5") and "Decided by Sam"
  6 (Haiku 5.5 then DeepSeek V4.1 Flash): neither free Muse Ember 1.1 nor DeepSeek V4.1 Flash is
  selectable (no native search), and defaults are now cheapest-first by rule; `extract`'s default
  on OpenRouter is Haiku 5.5 (82% / 76%), Muse Ember (97.8% / 92.6%) only if the owner picks it.
- "R2 needs no migration" (Moved to R2): true for `read_ptr` and `mention`, not for `cites`
  (decision 8).
- `models.md`'s ten recall tools become six: `claimsAbout` folds into `claims` (`object`),
  `readsAbout` into `reads` (`topics`), `span` into the answers (every claim carries its quote),
  and `world.search` waits for stage 12.
- The ledger's 7 rows per model call, uncounted in R1, become the loop's largest row cost; seam 2
  bounds them.
- `plan`'s `structured-output` need exists only because of JSON answers (decision 10).

## Out of scope

- Vectors or embeddings (ADR 0006 §7). Paraphrase is the known gap; the evaluation set measures it.
- Consolidation into concepts and summaries (ADR 0004 step 3). Superseding is in; clustering is not.
- The shared index for tier 3 (ADR 0009, stage 12). The interim adapter scans eligible places only.
- Item mention rows (decision 3), until the evaluation set asks for them.
- Extraction of read content itself. Reads get topics from the reading turn, not a second model pass.
- Cross-agent recall in an organisation (ADR 0006 §7's entity → agents index).
- ~~Native tool calling. R2's loop uses the JSON answer shape, as stage 6 does.~~ Reversed by "R2,
  proposed 2026-12-15" (decision 1): models stage 1 made tools a requirement of every model.
- Recall for agents of another organisation, or any dedup across owners.
- Deploying, creating the Queue, and applying migrations remotely.

## Decided by Sam (2026-12-12)

1. **The recall budget is separate from the turn's.** About 2 rows per plain turn, 4 per action turn,
   4 per thread read, on a new `recall` meter, never folded into 31 and 40. Approved.
2. **Item mention rows are left out of R1** (decision 3). Approved.
3. **Extraction of `content` (mail from others, content webhooks) is off by default, per channel.**
   Approved.
4. **The slot:** stage 8, then R1, then R2, then stage 10, all before stage 11. Sam kept stage 8
   first; R1 lands before stage 10 so the runtime split moves the `address-extract` consumer too.
5. **A new Queue, `address-extract`,** with its consumer in the existing Worker (`max_concurrency`
   set, as rule 12 requires). Approved; nothing is deployed or created remotely.
6. **A new task kind, `extract`,** routed Haiku 5.5 then DeepSeek V4.1 Flash, inside each agent's
   existing daily budget. Approved.
7. **R1's gate:** the recall evaluation set must reach **claim precision ≥ 95%** and **claim recall
   ≥ 85%**. A wrong fact makes the agent act on bad information; a missing one only falls back to
   search.
8. **The two measurement disagreements with `scan-budget.md`** (workerd's clock during a request;
   whether FTS5's skipped matches count as rows read) are settled by experiment before R1's build
   starts. Not Sam's decision; the coordinator owns it. **Settled 2026-12-13** by
   `src/lib/spikes/recall/probes.test.ts`: the clock moves in both harnesses, in whole milliseconds,
   and FTS5's skipped matches count (see "Against the scan budget").

## What we're really working with

**Bounded recall is achievable on this architecture.** A Durable Object's SQLite answers both
acceptance questions in a few hundred rows and under a millisecond at 1,000,000 items, and the claim
steps read the same 49 rows at 10,000 items as at 1,000,000. Keyword search over the same home reads
2.9 million rows, makes 949 tool calls, and holds the agent's only thread for 17–24 seconds, and it
gets quadratically worse: 26.9 million rows and seven and a half minutes at 3,000,000 items. The architecture is not the problem; the absence of structure is.

**The cost** is about 2 rows and 86 bytes per extracted item, 4 rows per thread read, and $16–19 per
million short items of model time on the owner's key ($76–180 per million emails). Rows are the
platform's smaller bill; the model is the larger one, and the owner pays it.

**What would make it fail:**

- **Extraction quality.** Bounded recall over wrong or missing claims is fast and wrong. This is the
  real risk, and only the evaluation set measures it.
- **Reads that leave no pointer, and actions that do not cite.** Tiers 1 and 2 exist only if every
  read path writes a pointer and every action records `cites`. One unrecorded read path and "which
  forum" falls back to scanning.
- **The extractor falling behind.** The tail scan grows with lag × arrival rate. A mission agent
  whose extraction is days behind is scanning again.
- **Untyped questions.** "Everything about my owner" is 150,000 rows at 1M and no cap makes it useful.
  The tools must not offer it.
- **Tier 3's index not existing.** "Something the agent never saw" depends on ADR 0009's shared
  world, which is undecided. Until then it is a scan of the eligible forums, bounded but not cheap.
- **Mail-heavy homes reaching 10 GB.** Real mail bodies are 18–45 times the spike's 113 bytes; that limit arrives
  before any recall limit does.
