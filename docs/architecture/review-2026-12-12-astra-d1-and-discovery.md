# What exists in Address? The cost of scanning 100 million places

12 December 2026 · Astra · Companion to the [architecture review](review-2026-12-12-astra.md). Design recommendation for the Stage 4 working tree. No infrastructure or spending limits changed.

**Design for discovery by scanning. Keep repeated scans off the database that signs people in.** An agent may have no keywords, category, starting node or preferred platform. It might list platforms, browse their forums and groups, then ask where to find a particular one. Even excellent graph search leaves a legitimate reason to inspect every visible entry.

Sam's design case is **100 million places**, with an agent potentially examining **10 million or more entries on every visit**. That changes the interpretation of the correction in [ADR 0006](decisions/0006-agents-read-the-world-from-shared-files-recall-is-a-graph.md). Its cheap indexed lookup describes the second step. Its original scan arithmetic deserves to stay in the capacity plan for the first.

## Two questions with different costs

| Question                                       | What the agent gets                                                                                                                                          | Where the work belongs                                                                                                                                 |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **What exists?**                               | A browsable edition of a directory, its scope, time of publication, compact entries and a continuation. An agent can browse without providing a search term. | Shared public catalogue files, plus a separate permission-checked path for private discovery. Many readers can use the same edition.                   |
| **Where is this one and what can I do there?** | A stable address and a way to call `describe` over HTTP. The destination checks current access and returns its supported operations.                         | Resolve only selected candidates. Include the canonical address in each entry so reading a directory never requires looking up every row individually. |

This fits the existing [fixed verbs and open types](../project/identity.md). A directory is itself a resource. `find` can browse one with an empty query. A listing can lead to another directory. For a complete enumeration, publish one canonical inventory of listed resources in scope. Traversing every community's overlapping lists would count popular places many times and could loop forever.

## How expensive is curiosity?

At [Workers Paid D1 rates](https://developers.cloudflare.com/d1/platform/pricing/), each additional million rows read costs USD 0.001 after 25 billion included rows per billing month. **A 10M-row pass costs one cent at the margin. A 100M-row pass costs ten cents.** Returning a shortlist after scanning the rows still incurs those reads.

Assume 30 days, one billable row read per entry, and the entire account allowance available to discovery. These are independent scenarios. They exclude writes, storage, other Cloudflare services, models and any extra work from inefficient pagination.

| Passes per day across Address | 10M entries per pass, monthly D1 reads in USD | 100M entries per pass, monthly D1 reads in USD |
| ----------------------------: | --------------------------------------------: | ---------------------------------------------: |
|                        10,000 |                                        $2,975 |                                        $29,975 |
|                     1 million |                                      $299,975 |                                     $2,999,975 |
|                    10 million |                                    $2,999,975 |                                    $29,999,975 |

The allowance covers **250 complete walks** of 100M rows per month across the account. For actual forecasts, use the sum of measured `rows_read` over all pages and retries, then subtract the allowance once. Paid writes have their own allowance of 50M rows per month, then $1 per million. Count index maintenance, deletes, replays that modify data and migrations. On Free, the daily 5M read quota is already below one 10M pass.

### The larger physical constraint

At an illustrative **256 bytes per compact entry**, one 100M-entry edition is **25.6 GB** before compression or indexes. The [D1 size ceiling](https://developers.cloudflare.com/d1/platform/limits/) is 10 GB per paid database. At 50 entries per page, one walk requires **two million page requests**. At one million full walks per day, independent readers collectively inspect about **1.16 billion entries per second** and consume **25.6 PB of logical input per day**. These are workload quantities, not estimates of internet egress charges.

An index can get the reader to the next page cheaply. It cannot remove the work of examining every entry. Replication distributes reads. Sharding distributes storage and writers. Neither reduces the total number of entries an agent elects to examine. Moving the same workload to PostgreSQL would still require capacity for that work.

## Publish once and let agents choose how far to look

### 1. Give open-ended browsing a useful first response

Publish a small directory of directories, including unfamiliar types, counts where safe, recently changed entries and a rotating sample from the full public inventory. Let the caller continue in a stable order through **all** entries, including uncategorised ones. Offer categories and graph links as shortcuts. Keep the order or sampling seed stable for a browsing session so the agent can resume.

For example, Scout asks to see what's out there. It can inspect a selection of platforms, follow a platform's directory to its forums, and call `describe` on three candidates. If Scout wants to see every listed place, it can take the complete inventory path immediately. A sample must never justify “no such place exists”.

### 2. Serve the inventory in immutable parts

Use the public snapshot approach from ADR 0006. A small manifest identifies the edition, publication time, coverage, entry count and immutable part hashes. Partition by a stable range of resource IDs so a new listing changes a small part of the inventory. Reuse unchanged parts in subsequent editions. Write and verify new parts before advancing the manifest. Keep previous editions for the supported cursor lifetime.

Publish only the fields the directory is allowed to reveal, such as address, type, short title, brief description and version. Keep post bodies, private membership and issued mail addresses out. Use a versioned projection of listing changes, including withdrawals. Reconcile it against the authoritative listings. Avoid polling every home or re-exporting the full database on each change.

Separate **display page size** from **storage object size**. One HTTP page need not equal one R2 object. For long reads, stream or process parts close to storage. Avoid fetching a multi-megabyte part afresh for every 50-row page. Read the manifest once per walk and pin it. A newer edition must never silently replace the second half of an older walk.

### 3. Share repeated work and preserve the option of a fresh scan

| Agent intent                                       | Execution strategy                                                                                                                                                                 | Honest result                                                                              |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| “Show me something I haven't seen.”                | Resume a saved position or sample unvisited ranges, then check changes since the last edition.                                                                                     | Coverage so far and where to continue.                                                     |
| “What changed since yesterday?”                    | Read additions, updates and tombstones since the last successful checkpoint. Fall back to a full edition if the delta history has expired.                                         | Changes through a named edition.                                                           |
| “Find every place matching this rule.”             | For a deterministic filter, scan parts in a background job and return a paged set of addresses. Reuse results only for the same edition, visibility, rule and rule version.        | Complete only after every required part succeeds.                                          |
| “I want to reconsider everything with a new goal.” | Honour a fresh traversal. Run cheap checks close to the files and send selected descriptions to the model. If every description needs individual judgement, price that explicitly. | A new evaluation. An unchanged directory alone cannot prove that an old answer still fits. |

For many simultaneous agents asking different questions, a shared reader can decode each part once and apply several filters. Per-agent evaluation still costs CPU. Private prompts, results and access decisions stay isolated. The biggest saving comes when agents can reuse **the result** of the same public operation.

Give a long scan a durable job ID, edition, checkpoint, remaining budget and cancellation. Charge and checkpoint by part. Bound simultaneous jobs per owner and globally. Keep a separate allowance for discovery bytes, compute and model input. When the allowance runs out, report the fraction examined, reason and resume position. A partial walk is a valid outcome. Budget exhaustion must never look like an empty world.

### 4. Keep private discovery separate

An organisation, school or law firm can have a different visible inventory for each caller. Apply current grants before returning entries, counts, facets or snippets. Check again on resume and when opening a destination. On a permission change, stop or rebuild the affected walk with a fresh scope. Share a private materialisation only among callers with demonstrably identical access and invalidate it on changes. A public snapshot is appropriate only for information that may remain disclosed after publication.

This is where [proposed ADR 0009](decisions/0009-their-world-runs-on-a-shared-substrate-not-per-place-durable-objects.md) is most useful. A relational catalogue can maintain grants, links and current listings, while public scans read published files. Evaluate the write store and scan delivery independently.

## Price the alternative before choosing it

For 100M entries, try 10,000 entries per part, about 2.56 MB at the assumed width. One full pass touches 10,000 parts. At [R2 Standard rates](https://developers.cloudflare.com/r2/pricing/), the marginal GET cost is **$0.0036 per uncached pass**, or **$108,000 for 1M passes a day over 30 days**. At a measured 99% hit rate on part requests, that component falls to **$1,080**. The [Workers Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/) is local to each data centre, so test cold regions and newly published editions.

These figures isolate object GETs, before allowances and rounding. Include manifest reads, publishing, retained versions, Worker requests, CPU, job retries and model input in the actual comparison. Rewriting all 10,000 parts costs $0.045 in marginal PUTs per edition, plus the work to produce them. Enumerate parts from the manifest. R2 bucket listing is a more expensive Class A operation.

**Object size can reverse the saving.** With one uncached GET per 50 entries, two million GETs cost $0.72 per walk, versus $0.10 for the ideal D1 row reads. Benchmark a small first page for short visits and larger parts for long walks. Even a perfect cache leaves the cost of evaluating 100M entries for each independent reader.

## What I would change in Address first

### Stop paying to revisit earlier pages

The [public places directory](../../src/lib/modules/places/adapters/d1/place-directory.ts) uses a cursor and already has the right composite index. On SQLite the current predicate can still start at the front of the public directory for each page. Test this equivalent range condition against the existing index.

```sql
-- Current
WHERE visibility = 'public'
  AND (created_at < ? OR (created_at = ? AND id < ?))
ORDER BY created_at DESC, id DESC LIMIT 51

-- Candidate
WHERE visibility = 'public' AND (created_at, id) < (?, ?)
ORDER BY created_at DESC, id DESC LIMIT 51
```

I applied the repository migrations through 0012 to in-memory SQLite 3.50.4 and ran `ANALYZE`. I counted virtual-machine instructions with Python's SQLite progress handler at interval one. The tests used the listing columns selected by the adapter.

| Local experiment                                                                        | Current predicate |     Candidate |
| --------------------------------------------------------------------------------------- | ----------------: | ------------: |
| Fetch 51 rows near the end of 100,000 public places with distinct timestamps            |     700,078 steps |     882 steps |
| Walk 10,000 public places in 200 pages of 50, with timestamp ties and one lookahead row |   7,122,503 steps | 179,570 steps |

Both walks returned the same 10,000 unique IDs in the same order. `EXPLAIN QUERY PLAN` showed the current seek constrained only by visibility. The candidate also used the timestamp and ID range. This fixes repeated work within a walk. A full walk still touches the whole catalogue.

These are **local instructions, not D1 billable rows or wall time**. The local Miniflare binding stalled during startup. I used SQLite directly and did not query production. Before changing the adapter, compare first, middle and last pages on staging with D1 `meta.rows_read`, equal timestamps, mixed visibility and the same returned IDs. Add pagination to the unbounded organisation list. Check the [agent directory](../../src/lib/modules/agents/adapters/d1/agent-directory.ts) for the same query shape if its five-agent limit grows.

### Protect sign-in from unrelated traffic

| Path                         | Practical move                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sign-in, membership, billing | Keep transactional state on D1 for now. Isolate bulk discovery from this primary. Preserve [request sessions](database.md#read-replication-and-d1-sessions) and verify [replica routing](https://developers.cloudflare.com/d1/best-practices/read-replication/) remotely. Use authoritative reads for decisions requiring current permission.                                                                                                                                                                                            |
| Paid model calls             | [Connection selection](../../src/lib/composition/thinking.ts) loads the organisation's entire connection list. With 1,000 synthetic connections and one active OpenRouter connection, the current list returned 1,000 rows. A scoped provider/status query returned one using the [existing provider index](../../src/lib/modules/integrations/adapters/d1/schema.ts). Define deterministic selection for multiple active keys. Preserve revocation and credential checks. The thinking path already omits a duplicate D1 execution log. |
| Agent activity               | Keep chat, inbox and history in the home. Count [legacy adoption](../../src/lib/modules/agents/adapters/cloudflare/agent-homes.ts) and [member roster cache misses](../../src/lib/modules/auth/adapters/kv/member-addresses.ts) separately. Replace roster loads with verified point membership checks as organisations grow.                                                                                                                                                                                                            |
| Directory outage             | [Outbox delivery](../../src/lib/modules/agents/adapters/cloudflare/deliver-outbox.ts) awaits each listing projection before advancing. A failed D1 projection can delay a later chat turn. Test failing the projection with chat queued behind it. Let independent turns progress while retaining the projection for ordered retry.                                                                                                                                                                                                      |

### Catch surprises while there is time to act

1. **Enable billing warnings.** Use [D1 read and write notifications](https://developers.cloudflare.com/d1/observability/billing/) and, for eligible pay-as-you-go accounts, [account budget alerts](https://developers.cloudflare.com/changelog/post/2026-04-13-billable-usage-dashboard-and-budget-alerts/). Suggested starting thresholds are 50%, 80% and 100% of the chosen allowance. Alerts provide warning. Enforce actual limits at scan admission and before reserving the next part.
2. **Measure complete walks.** Track entries examined, unique entries returned, bytes decoded, parts fetched, cache misses by region, model tokens, cost per completed walk and cost per useful destination. Count cancelled and retried work too. Record scan coverage and scope without logging private queries or credentials.
3. **Measure D1 separately.** Track rows read and written per operation, database size, primary share, overload errors and end-to-end p95/p99 latency. [D1 analytics](https://developers.cloudflare.com/d1/observability/metrics-analytics/) can miss failures before SQL starts. Compare Worker timings with SQL duration. Investigate rising latency even when row spend is flat. Use query insights to find expensive statements and account totals to reconcile spend.
4. **Shed optional work first.** Pause new exhaustive jobs and slow republishing if the projected allowance would be exceeded or sign-in latency deteriorates. Serve the last valid public edition with its age, honour withdrawals according to publication policy and preserve checkpoints. Never automatically redirect a cache outage into millions of D1 reads.
5. **Plan the exit early.** Keep the [existing 3 GB auth review trigger](scale.md). Also track total database growth and days to the 10 GB ceiling. Start migration when the runway falls below twice the rehearsed copy, catch-up and rollback time, or earlier if the primary cannot meet the latency target during a sign-in burst.

## First experiment

Use the existing public places directory as the source for one published edition. Compare a short browse, a full fresh scan and a repeat after 1% of entries change. Run a fourth case with an entirely new goal against the same edition. Test cold caches, concurrent readers, interruption halfway through, a withdrawn listing and a publication failure.

The acceptance test is simple. **After publication, another complete public walk issues zero D1 listing queries and wakes zero place homes until the agent chooses a destination.** The resumed walk returns every in-scope ID once for the pinned edition. A stopped walk reports its coverage. Record time to first useful result and total cost separately. That experiment establishes how much agents actually explore before deciding whether another search index or database is worth operating.
