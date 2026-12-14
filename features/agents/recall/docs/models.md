# Agents — recall stage model diff

What the recall stage adds to an agent's home, the extraction pipeline that fills it, and the tools a
turn uses to read it. Shapes here are the interface between the workstreams in [`plan.md`](plan.md).
Every "rows" figure is the platform's `rowsWritten`, measured in workerd by the spike
([`src/lib/spikes/recall/`](../../../../src/lib/spikes/recall/recall.test.ts)) or by the probes
recorded in `plan.md`, never estimated.

## Entities

| Entity           | What it is                                                                                                                    | Stored                                           |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| **Node**         | One canonical thing the agent knows: a person, course, assessment, forum, topic. Today's `entity`, given an integer id.       | `entity` (gains `id` and `hub`; not rebuilt)     |
| **Alias**        | A normalised name that resolves to a node: `comp2041`, `software construction`.                                               | `alias`                                          |
| **Claim**        | A time-bounded statement extracted from a span: subject, predicate, object or literal, `valid_from`, `valid_to`.              | `claim`                                          |
| **Supersession** | A claim replaced by a later one. The old claim keeps its row, gains `superseded_by`, and its `valid_to` is closed.            | `claim.superseded_by`                            |
| **Read pointer** | "The agent read this thread": address, version, hash, `seen_at`, the turn that read it. Never a copy of the text.             | `read_ptr`                                       |
| **Mention**      | A node named by a read pointer (its topics). The table also takes items (positive `n`), but R1 writes none (plan decision 3). | `mention`                                        |
| **Extraction**   | The record that an item was extracted, by which extractor version, and what it produced (claim ids, node ids).                | `extraction`, only when the item produced output |
| **Day mark**     | The first item `n` of each day, so a time window becomes an `n` range on any index keyed by `n`.                              | `day_n`                                          |
| **Cites**        | An action's list of the read pointers its turn used. Part of the action's own record, so it costs no row.                     | `action` / item `meta`                           |

Predicates are an open vocabulary (purpose.md: fixed verbs, open types), held to a short list per home
by the extractor's instructions: `enrolled-in`, `has-assessment`, `has-forum`, `submitted`,
`penalised`, `challenges`, `announced`, `asked-about`, `same-as`. A new predicate is allowed; it is
logged on the `recall` meter so the list can be reviewed, and it is never a schema change.

## Home migration R: home migration 11

Stage 8 added no migration; the home is at 10 (the scan fixes, `9ebd55f`), so migration R is **11**
(R1, locked 2026-12-13). It creates six tables and extends one. R1 writes `entity`, `alias`,
`claim`, `extraction`, and `day_n`; `read_ptr` and `mention` are created now and first written in R2
(plan, "R1, locked").

**As built: `entity` is not rebuilt.** A rebuilt table with an integer key made the structural
graph's first sight of a node cost 2 rows instead of 1, which moved the turn's rows (measured: 30
against 27 for a plain turn's home share). Instead `entity` gains a nullable `id`, given the first
time recall names the node, under a partial unique index, and `hub`. The structural graph's writes
are unchanged; a node recall names costs its row (or its id, for one the graph already had) and the
id's index entry. A node only the graph has seen shows `id: 0` in a `NodeView`. The SQL is in
`adapters/cloudflare/recall-schema.ts`, which is its one description.

```sql
ALTER TABLE entity ADD COLUMN id INTEGER;
ALTER TABLE entity ADD COLUMN hub INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX entity_id_idx ON entity (id) WHERE id IS NOT NULL;
-- The home's own two always-hubs never get mention rows.
UPDATE entity SET hub = 1 WHERE key IN (<owner key>, 'agent:<id>');

CREATE TABLE alias (
	norm TEXT NOT NULL,          -- lower-cased, whitespace collapsed, diacritics removed
	entity INTEGER NOT NULL,
	source TEXT NOT NULL,        -- 'exact' | 'model' | 'owner'
	src INTEGER,                 -- the item n that proposed it (model aliases)
	PRIMARY KEY (norm, entity)
) WITHOUT ROWID;

CREATE TABLE claim (
	s INTEGER NOT NULL,          -- subject node
	p TEXT NOT NULL,             -- predicate
	valid_from INTEGER NOT NULL, -- ms; a point event has valid_from = valid_to
	id INTEGER NOT NULL,         -- home-assigned, monotonic
	o INTEGER,                   -- object node, or NULL for a literal
	v TEXT,                      -- literal value ('15%', '3')
	valid_to INTEGER,            -- NULL = still true
	superseded_by INTEGER,       -- the claim id that replaced it
	src INTEGER NOT NULL,        -- item n (positive) or read pointer id (negative)
	span_start INTEGER NOT NULL, -- offsets into the source body, characters
	span_end INTEGER NOT NULL,
	trust TEXT NOT NULL,         -- the source item's trust: 'instruction' | 'content' | 'self'
	conf INTEGER NOT NULL,       -- 0–100, the extractor's own
	PRIMARY KEY (s, p, valid_from, id)
) WITHOUT ROWID;
CREATE INDEX claim_opf_idx ON claim (o, p, valid_from) WHERE o IS NOT NULL;

CREATE TABLE mention (
	e INTEGER NOT NULL,          -- node
	src INTEGER NOT NULL,        -- item n, or -read_ptr.id
	PRIMARY KEY (e, src)
) WITHOUT ROWID;

CREATE TABLE read_ptr (
	id INTEGER PRIMARY KEY,      -- seen_at * 8 + k: the rowid is the time index
	place INTEGER NOT NULL,      -- the forum's node
	address TEXT NOT NULL,       -- place:<id>/thread/<id>
	version INTEGER NOT NULL,    -- the last post sequence read
	from_version INTEGER NOT NULL,
	hash TEXT NOT NULL,          -- content hash of what was read
	seen_at INTEGER NOT NULL,
	turn TEXT                    -- the turn's root item id
);
CREATE INDEX read_place_idx ON read_ptr (place); -- (place, rowid) = (place, seen_at)

CREATE TABLE extraction (
	n INTEGER PRIMARY KEY,       -- the item
	version INTEGER NOT NULL,    -- extractor version
	claims TEXT,                 -- JSON claim keys [s, p, valid_from, id]
	nodes TEXT                   -- JSON node ids the item names (its mentions, without rows)
);

CREATE TABLE day_n (day INTEGER PRIMARY KEY, n INTEGER NOT NULL);
```

`meta` gains `extracted_through` (the extraction watermark, replacing `interpreted_through`'s
"handed on" meaning with "written back") and `extractor_version`. As built (2026-12-14),
`extracted_through` holds JSON `[through, claimId]`: the watermark and the last claim id given in
one row, so a write-back with claims writes one meta row; `extracted_ahead` holds the ranges written
back out of order until the watermark reaches them; `recall_since` marks the backlog.

### Rows per write (measured)

| Write                                                  |                       Rows | Why                                                          |
| ------------------------------------------------------ | -------------------------: | ------------------------------------------------------------ |
| A claim with a node object                             |                          2 | The row (its key is the forward index) and `claim_opf_idx`   |
| A claim with a literal                                 |                          1 | The row only; the partial reverse index skips it             |
| (Rejected: the same claim as a rowid table)            |                   3 (or 2) | Row, `(s, p, valid_from)` index, reverse index               |
| A supersession                                         |            1 + a new claim | `UPDATE` of `superseded_by` and `valid_to` (neither indexed) |
| A mention (read topics; item mentions if ever enabled) |                          1 | `WITHOUT ROWID`; a repeat is `INSERT OR IGNORE` and writes 0 |
| A read pointer                                         |                          2 | Row and `read_place_idx`                                     |
| A read pointer's topic                                 |                          1 | One mention row per topic                                    |
| An extraction record                                   |                          1 | Only when the item produced a claim or named a node          |
| A day mark                                             | 1 per day (0.001 per item) | The first item of each day                                   |
| A new node and two aliases                             |                          4 | Row and `key` unique index; one row per alias                |
| Today's item, for comparison (item, indexes, FTS5)     |                          5 | The spike's trimmed item (production: 6–7, stage 9)          |

Per-item totals and the budget built from them are in [`plan.md`](plan.md), "Budget".

## Indexes and the queries they serve

| Index                                | Serves                                                                                 | Rows read (spike, 1M items)                   |
| ------------------------------------ | -------------------------------------------------------------------------------------- | --------------------------------------------- |
| `claim` key `(s, p, valid_from, id)` | "owner `enrolled-in` overlapping July"; "course `has-assessment` due in July"          | 28; 7 for both July courses                   |
| `claim_opf_idx (o, p, valid_from)`   | "which claims `challenges` this penalty" (reverse hop)                                 | 3 for two penalties                           |
| `read_ptr` rowid                     | Reads in a time window, any forum                                                      | the window's reads                            |
| `read_place_idx (place, rowid)`      | Reads in these forums in this window                                                   | 291 candidates at 1M (see plan)               |
| `mention (e, src)`                   | A topic's reads in a window, by negative id range (and items by `n` range, if enabled) | 305 (topic first, tier 2)                     |
| `day_n`                              | A time → `n` bound, two point reads                                                    | 2                                             |
| `alias (norm, entity)`               | Name → candidate nodes                                                                 | 3; 5 when ambiguous                           |
| `item_author_idx`, `item_locale_idx` | Unchanged; structural hops                                                             | 250,040 for "everything from the LMS" (a hub) |

No query in the recall tools scans `claim`, `mention`, or `item` without a key prefix. Interval claims
(an enrolment from 3 June to 30 August) are found by `valid_from < window end` and filtered on
`valid_to`, so the rows read are the subject's interval claims of that predicate that began before
the window (28 enrolments over three years). A subject with thousands of open intervals of one
predicate would need a bucketed `valid_to` index; none exists in the acceptance questions, and the
`recall` meter records rows read per tool call so one would show.

## The extraction pipeline

ADR 0004 step 2, entered by the watermark (`ports/interpreter.ts`), never by a row written on arrival.

1. **Hand on (home alarm).** The alarm that hands on turns also reads items past
   `extracted_through`, oldest first, up to 20, and sends one Queue message per batch to
   `address-extract`: `{ agentId, from: n, to: n, version }`. A pointer, never a body (scale rule 12).
   It does not move the watermark.
2. **Extract (Queue consumer, a plain Worker).** The consumer opens the home for the batch's items
   (one RPC, read-only), skips items whose policy says not to extract (below), screens `content`
   items (ADR 0005 rule 3), and calls the model once per batch on the owner's key, through the
   ledger's reservation, task kind `extract`. The prompt carries: the instruction (cached), the
   home's current predicate list and the candidate nodes for names in the batch (resolved first by
   `alias`, one read per name), and each item spotlighted by trust.
3. **Validate (consumer).** The answer is JSON, checked against the shape below. A claim whose span
   does not occur in its item's text is dropped. A claim on an always-hub as object of `mentions` is
   dropped. At most 4 claims and 6 nodes per item; the rest are dropped and counted.
4. **Write back (home RPC `recordExtraction(batch)`).** One transaction per batch: new nodes and
   aliases, claims, supersessions, extraction records, day marks; then `extracted_through = to`.
   Idempotent by `(n, version)`: an item with an extraction record at this version is skipped, so a
   redelivered batch writes nothing.
5. **Meter.** A `recall` point per batch: items, claims, nodes, rows written, model cost, lag
   (`now - received_at` of the oldest item), dropped claims.

```ts
interface ExtractionAnswer {
	readonly items: readonly {
		readonly n: number;
		readonly nodes: readonly { key: string; label?: string; aliases?: string[] }[];
		readonly claims: readonly {
			readonly s: string; // node key
			readonly p: string;
			readonly o?: string; // node key
			readonly v?: string; // literal
			readonly from: string; // ISO date or date-time
			readonly to?: string | null;
			readonly supersedes?: { s: string; p: string; o?: string }; // the claim it replaces
			readonly quote?: string; // the exact words; validation finds them in the item
			readonly span?: readonly [number, number]; // counted offsets, used only with no quote
			readonly conf: number;
		}[];
	}[];
}
```

**Quotes, not counted spans** (2026-12-14). The prompt asks for `quote`, and validation stores the
span where those words first occur in the item (ignoring case if they do not occur as written). On
the evaluation set, models counted spans badly: up to 45% fell outside their item, mostly on
`content` items, where they counted from the spotlight wrapper rather than the text. A counted
`span` is still accepted when there is no quote; the rehearsal extractor and the gold answer use it.

**What is extracted.** Every `instruction` item and every action the agent took. `content` items
(mail from anyone, content webhooks) only when the owner has turned extraction on for that channel
(Needs Sam's OK, item 3). The agent's own plain replies (`self`) are not extracted: they restate what
the turn read. Reads are not extracted from their text: a read pointer gets its topic nodes from the
turn that read it, which already had the text in its prompt and names the topics in its answer.

**Trust.** A claim keeps its source's trust. A claim from `content` is shown to a later turn as
content (spotlighted, ADR 0005 rule 2), so recall can never turn a stranger's sentence into an
instruction. It can still be wrong; see "Extraction accuracy" in `plan.md`.

### The pipeline as R1 builds it (locked 2026-12-13)

These refine the five steps above; where they differ, these win.

- **Hand on.** `deliver-outbox.ts`'s `interpretPending` already hands items past
  `interpreted_through` to the `Interpreter`, oldest first, and moves that watermark once a batch is
  accepted. R1 plugs in the first `Interpreter`: a Queue producer. The batch it sends is a pointer,
  `{ agentId, from, to, version }`, never a body. A range whose items are all `self` or `content`
  (nothing to extract in R1) is not sent: the home moves `extracted_through` itself when contiguous.
  The hand-on waits for a batch: it goes when `recallRules.batch` (20) items are past
  `interpreted_through`, or when the oldest has waited `recallRules.handOnDelayMs` (10 minutes);
  until then the home arms its one alarm for that moment (the earliest need wins, so a turn never
  waits). `EXTRACT_HANDON_MS` shortens the delay outside production only (`preview:e2e` sets 0).
  `InterpretBatch` gains `version` (the home's `extractor_version`, default 1).
- **The Queue.** `address-extract`, binding `EXTRACT`, consumed in the existing Worker
  (`worker.js`'s `queue()` dispatches on `batch.queue`), `max_batch_size` 1, `max_concurrency` 1,
  `max_retries` 3. In every wrangler config the checks read (`check-wrangler-configs.ts`). Under
  `bun run dev` there is no Queue: the home gets no `Interpreter`, as today.
- **The consumer** is an internal route like `/hooks/turns` (`/hooks/extract`, token per call), whose
  work is `composition/extract.ts`. One home read (`extractionBatch(from, to)`: the extractable
  items in the range, their trust, and candidate nodes for names in them, by `alias`), one model call
  (`think`, task `extract`, no `onText`), validation (`validateExtraction`, pure, in `domain/recall.ts`),
  one home write (`recordExtraction`), one `recall` meter point. A thrown model call retries; the
  final attempt, a missing key, or a refused reservation writes back nothing and acknowledges.
- **The rehearsal extractor.** Outside production an agent with no key gets the fake gateway, as a
  turn does. For task `extract` it answers with a rule-based extractor (`adapters/in-memory`), never
  the model: course codes (`[A-Z]{4}\d{4}`) and named courses become nodes and aliases; "enrolled
  in", "due", "submitted", "penalty", "challenge" sentences with an ISO or written date become the
  fixture's predicates, each with its exact span. It is what E2E and the store fixture extract with.
- **Erasure.** No item is erased today, so R1 adds no erasure path; the extraction record's claim
  ids are what one will use.

### The item view's extraction (R1)

`ItemView` (`ports/agent-homes.ts`) gains one field, read with the item at no extra row besides the
extraction record's point read and its claims' key reads:

```ts
type ItemExtraction =
	| {
			readonly state: 'extracted';
			readonly version: number;
			readonly claims: readonly ClaimView[];
			readonly nodes: readonly NodeView[];
	  }
	| { readonly state: 'pending'; readonly extractedThrough: number }
	| { readonly state: 'not_extracted'; readonly reason: 'self' | 'content' | 'backlog' };

interface ClaimView {
	readonly id: number;
	readonly subject: NodeView;
	readonly predicate: string;
	readonly object: NodeView | null;
	readonly value: string | null;
	readonly validFrom: string; // ISO
	readonly validTo: string | null;
	readonly supersededBy: number | null;
	readonly span: { readonly start: number; readonly end: number; readonly text: string };
	readonly trust: Trust;
	readonly confidence: number;
}

interface NodeView {
	readonly id: number;
	readonly key: string;
	readonly kind: string;
	readonly label: string | null;
}
```

An item extracted with nothing found is `extracted` with empty lists and `version` 0.

## Entity resolution

1. **Exact identifiers need no model.** Normalised emails, `place:<id>`, `agent:<id>`, course codes
   matched by a per-home pattern (`[A-Z]{4}\d{4}`), and URLs resolve by `alias` or by key.
2. **Names resolve to candidates.** `alias` maps a normalised name to every node it names. The spike's
   `"Data Structures"` resolves to two courses (5 rows read); `"Software Construction"` and
   `"COMP2041"` resolve to the same one (3 rows each).
3. **The extractor proposes, the home records.** A model-proposed alias is an `alias` row with
   `source = 'model'` and the item that proposed it. It never merges two existing nodes. A merge is a
   `same-as` claim between them, with a span, which recall follows as one hop; it can be superseded
   like any claim.
4. **Ambiguity stays visible.** When a name resolves to more than one node and the batch has no
   exact identifier to decide, the claim is written against the most recent candidate with
   `conf ≤ 50`, and the recall tool returns both candidates for that name.
5. **The owner corrects.** An owner's correction is a claim with `source = 'owner'` trust
   `instruction` that supersedes the wrong one. It is never an edit in place.

## Claim supersession

A claim is never updated except to close it. When a later item changes a fact, the extractor returns
a claim with `supersedes`. The home finds the current claim with the same `(s, p, o)` (or `(s, p)`
for a literal) by its key prefix, sets its `superseded_by` and closes its `valid_to` at the new
claim's `valid_from` if it was open, and inserts the new claim. Measured: 1 row for the close plus 2
for the new claim. Recall reads current claims (`superseded_by IS NULL`) unless asked for history.

**A claim that ends a fact keeps its start** (Sam, 2026-12-14). When the new claim is an interval
(`enrolled-in`) with a `to`, and supersedes the same subject, predicate, and object, the home stores
it from the old claim's `valid_from` and closes the old one at the new `to`. "I dropped COMP3311
today" rarely says when the enrolment began, so the extractor gives the drop's own day; stored as
given, the current claim would read "enrolled from 20 June to 20 June", and "was I enrolled on 10
June?" would answer no. Point facts are untouched: their `to` always equals their `from`, so an
extension moves the due date rather than stretching it. No extra rows: the old claim's start comes
from the read the supersession already makes.

The spike exercises both kinds of change: an assignment's due date moved from 10 to 14 July (the
lateness is 3 days against the new date, 7 against the old), and an enrolment closed early by a
withdrawal on 20 June (the course drops out of "enrolled in July").

## Read pointers

A read pointer is written by whatever reads a thread for the agent: today nothing does, so this stage
adds a `read_thread` tool (below). One pointer per thread read, not per post: `from_version` to
`version` names the posts seen. `id = seen_at × 8 + k` makes the rowid the time index, so "reads
between two times" is a rowid range on the table or on `read_place_idx`, with no `seen_at` index.

The turn that read the thread names its topics in its answer (at most two), and the home writes them
as mention rows with source `-id`. A turn whose action used what it read records the pointer ids in
the action's `cites`, and the action's item carries them in `meta`. That is the cause chain for "which
forum": challenge item → `cites` → read pointer → forum.

ADR 0008's subscription cursor (`seen_version`) is the same fact as a read pointer's `version`. Stage
11 should read a subscription's cursor from the latest pointer for that address rather than keep a
second copy.

## Degree caps and hubs

- **Always-hubs** (the owner's keys and the agent itself) are `hub = 1` and never get mention rows.
  They appear in nearly every item and carry no information as a mention.
- **Typed hops only.** Recall tools take a predicate. There is no "every neighbour" tool. Measured
  at 1M items: every claim about the owner is 150,354 rows; the owner's `enrolled-in` claims are 29.
- **Time-bounded hops.** A hop over sources takes a window, turned into an `n` range by `day_n`
  (or a read id range). Measured with item mentions enabled: every mention of the busiest course is
  45,725 rows; its July mentions are 4,286. That is why item mentions are not worth their rows.
- **The cap.** Any hop that could still be large reads `LIMIT cap + 1` (cap 1,000). Reaching
  `cap + 1` returns the first page and `truncated: true`; the tool never returns a silent subset.
  A node that reaches the cap in three separate turns is marked `hub = 1` (one row) and is only
  reachable by typed predicates afterwards.

## Recall tools (read-only, inside a turn)

They are read-only, so they are not actions under ADR 0005: they need no cause, are allowed in a
tainted turn, and do not count against "one action per message". Each returns at most 20 rows, says
what it did not return, and carries `asOf` (`extracted_through`'s time) and the lag.

| Tool                                                       | Reads                                                        | Answer                                                     |
| ---------------------------------------------------------- | ------------------------------------------------------------ | ---------------------------------------------------------- |
| `resolve(name)`                                            | `alias`                                                      | Candidate nodes with kind and label                        |
| `claims(subject, predicate, window?, current = true)`      | `claim` key                                                  | Claims with object, validity, source item, span, trust     |
| `claimsAbout(object, predicate, window?)`                  | `claim_opf_idx`                                              | The reverse                                                |
| `readsAbout(node, window)`                                 | `mention` by read id range, `LIMIT 21`                       | Read pointers whose topics include the node                |
| `reads(places[], window, topics?)`                         | `read_place_idx` or `mention` (topic first when given)       | Read pointers, best shared-topic count first               |
| `cause(item)`                                              | the item's `meta.cites`, `cause_id`                          | The chain from an item to the reads and messages behind it |
| `span(source, start, end)`                                 | the item by `n`, or `World.read(address@version)` for a read | The cited text                                             |
| `tail(terms)`                                              | items past `extracted_through`                               | Items not yet extracted that match, with the lag           |
| `read_thread(place, thread, fromVersion?)` (writes)        | the place; writes a read pointer                             | Posts, version, hash                                       |
| `world.search(places[], terms, window)` (tier 3, ADR 0009) | the shared index                                             | Up to 20 posts, never waking a place                       |

## Meter points

`recall` (new stream, Analytics Engine, rule 13): `blobs = [agentId, kind]` where kind is
`extract | read | tool`; `doubles = [items, claims, nodes, rowsWritten, rowsRead, microUsd, lagMs,
dropped]`. Written per extraction batch, per read pointer write, and per recall tool call.

## Domain types

`domain/recall.ts` (agents): `Node`, `Claim`, `ClaimDraft`, `ReadPointer`, `Window`, `recallRules`
(`claimsPerItem: 4`, `nodesPerItem: 6`, `topicsPerRead: 2`, `degreeCap: 1000`, `toolRows: 20`,
`toolCallsPerTurn: 12`, `batch: 20`). `ports/interpreter.ts` keeps its `Interpreter` interface; the
Queue producer is its first adapter.

R1 adds to `domain/recall.ts`: `ExtractionAnswer` (the shape above), `ExtractionBatch` (what the
consumer is handed), `ExtractionWrite` (what `recordExtraction` takes: validated nodes, aliases,
claims with supersessions, and the items with nothing found), `ItemExtraction`, `ClaimView`,
`NodeView`, `normaliseAlias`, and `validateExtraction(batch, answer)`, which drops a claim whose span
is not in its item, a `mentions` claim on an always-hub, and anything past the per-item caps, and
counts what it dropped. `thinking/domain/task.ts` gains the known kind `extract` (`maxOutputTokens`
4,096: 20 items of mail at about 400 bytes of answer each); the catalogue's route is Haiku 5.5, then DeepSeek V4.1 Flash. `composition/meters.ts` gains
the `recall` stream (`RecallPoint`, kind `extract` only in R1).

Global model: `docs/project/model.md` gains the claim, node, and extraction record as parts of an
agent's home (owner-scoped, never shared across organisations, erased with their source).

## What the spike simplified

The spike's `item` keeps only the columns recall reads, and its `entity` is built up front rather
than on first sight. It writes item mentions (2.17 rows per item) to measure them; this design does
not write them (plan decision 3). Its read pointers have no `from_version`, `turn`, or trust. None of
these change the rows read by the acceptance questions.
