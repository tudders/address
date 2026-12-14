# Agents — recall R1 handover (to R2)

R1 is the write side of recall: an agent remembers what it is told, as dated claims that cite their
exact words, without the turn noticing. Its contract is [`docs/plan.md`](docs/plan.md), "R1, locked
2026-12-13"; its journeys are [`docs/E2E.md`](docs/E2E.md), "R1". This file says where R1 stopped,
what was measured, where the build differs from the documents, and what R2 must know.

## Where R1 stopped

- **Built 2026-12-13, not committed, not deployed.** Everything is in the working tree of
  `feature/agents-and-places` on top of `bf8d7dc`. Three builders: A (the home's recall store),
  B (the extraction Queue, consumer, task kind, rehearsal extractor, meter), C (proof and
  measurement).
- **What exists.**
  - Home migration 11 (`adapters/cloudflare/recall-schema.ts`): `entity` gains `id` and `hub`;
    `alias`, `claim`, `extraction`, `day_n` are written; `read_ptr` and `mention` are created for R2.
    Both watermarks and `recall_since` start at the home's newest item, so nothing old is handed on.
  - The alarm hands items past `interpreted_through` to the `address-extract` Queue as a pointer
    `{ agentId, from, to, version }` (`queue-extract.ts`), batches of up to 20. A range with nothing
    to extract is passed over by the home itself while nothing is out.
  - `worker.js` `queue()` dispatches by queue name; `/hooks/extract` runs `consumeExtraction`
    (`composition/extract.ts`): one home read (`extractionBatch`), one `think` with task `extract`
    (no `onText`), `validateExtraction` (`domain/recall.ts`), one home write (`recordExtraction`),
    one `recall` meter point.
  - Outside production an agent with no key is answered by the rule-based rehearsal extractor
    (`thinking/adapters/in-memory/extractor.ts`); it is what E2E and preview extract with.
  - The item view (`GET /api/agents/<id>/inbox/<itemId>`) has `extraction`: `extracted` with each
    claim's span text and the nodes, `pending` with `extractedThrough`, or `not_extracted` with
    `self`, `content`, or `backlog`.
  - The store's read methods R2's tools will wrap: `resolve`, `claims`, `claimsAbout`, `tail`,
    `dayBounds` (`recall-store.ts`).
  - The evaluation set and scorer (`tests/fixtures/recall/`, `scripts/recall-eval.ts`,
    `scripts/recall-eval.test.ts`).

## Gates

| #   | Gate                                                                              | Result                                                                                                                                                                                                                                                                                                                     |
| --- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Unit suite, default and `SCAN_GUARD=full`; every new statement in scan-guard      | **Met.** 1,548 tests in 117 files, green both ways (stage 8: 1,403 in 110). Recall's statements are in scan-guard's inventory (`home (recall)`) and bounded.                                                                                                                                                               |
| 2   | `bun run check`, `bun run lint` (with `architecture:check`)                       | **Met.** 0 errors, 0 warnings; lint clean.                                                                                                                                                                                                                                                                                 |
| 3   | `rows-per-turn.test.ts`: turn rows 31 and 40 unchanged; recall rows within budget | **Met after the batching fix (Sam, 2026-12-14).** A plain turn writes 24 + 7 = 31 and an action turn 33 + 7 = 40, with the same frames. Recall: **1.99 rows per extracted item at the spike's mix** (target ≤ 4). First proof run measured 4.47 at the evaluation set's mix; see "Rows".                                   |
| 4   | `recall-store.test.ts`: acceptance question 1 at 1,000 items, ≤ 100 rows read     | **Met.** 47 rows read (spike: 49), every distractor out.                                                                                                                                                                                                                                                                   |
| 5   | E2E on preview: `agent-recall.e2e.ts` and the full suite green                    | See "E2E" below.                                                                                                                                                                                                                                                                                                           |
| 6   | The evaluation set and scorer; scorer in CI against the rehearsal extractor       | **Met as a structural check.** 200 sources, 52 questions, 94 gold claims. Rehearsal: precision 100%, recall 60.9% (R1's scope, 103 owner sources) / 64.9% (all 200); 35 of 52 questions answered with correct citations. **The quality gate (precision ≥ 95%, recall ≥ 85%) is open: it needs a real model on Sam's key.** |

### Rows (replayed in workerd)

**After the fix (current).** The first proof run found recall over budget (the table after this
one). Sam chose to fix before committing: the claim id counter now lives in the watermark's row
(`extracted_through` holds `[through, claimId]`), and the alarm hands on only when 20 items wait or
the oldest has waited `recallRules.handOnDelayMs` (10 minutes; `EXTRACT_HANDON_MS` sets it outside
production, and `preview:e2e` sets 0). Measured:

| Case                                                                     | Rows |   Per extracted item |
| ------------------------------------------------------------------------ | ---: | -------------------: |
| A batch's fixed rows (hand-on mark, write-back row)                      |    2 | 0.1 in a batch of 20 |
| Spike mix: 200 messages, 0.38 claims per item, batches of 20             |  398 |             **1.99** |
| 20-item conversation batch (10 messages, 10 replies; 4 name new courses) |   42 |                  4.2 |
| Isolated fact-bearing chat message, handed on alone                      |   12 |                   12 |
| Evaluation set, batches of 20                                            |  454 |                 4.41 |
| Evaluation set, one message per batch                                    |  648 |                 6.29 |

The budget is per extracted item at the spike's mix. Above 4 is what a message names (new nodes and
their aliases, a day mark per active day) plus, for a message alone in ten minutes, its batch's two
fixed rows. In a ten-turn conversation the alarm wrote nothing until the 20th item, then 1 row.

**First proof run (before the fix).** Per unit, from `rows-per-turn.test.ts` ("recall R1"):

| Unit                                                   | Enrolment turn | Action turn (2 batches) | Evaluation set, batches of 20 | Batches of 1 |
| ------------------------------------------------------ | -------------: | ----------------------: | ----------------------------: | -----------: |
| Hand-on mark (`interpreted_through`)                   |              1 |                       2 |                             6 |          103 |
| Extraction record                                      |              1 |                       2 |                            59 |           59 |
| Claims (2 on a node, 1 on a literal)                   |              2 |                       0 |                           128 |          128 |
| Supersessions                                          |              0 |                       0 |                             3 |            3 |
| New nodes (row and id 2, alias 1)                      |              5 |                       5 |                           189 |          189 |
| Id given to a node first seen by the graph (the owner) |              2 |                       0 |                             2 |            2 |
| Day mark                                               |              0 |                       0 |                            61 |           61 |
| Write-back watermark                                   |              1 |                       2 |                             6 |          103 |
| Claim id counter (`claim_id`)                          |              1 |                       0 |                             6 |           59 |
| **Total**                                              |         **13** |                  **11** |                       **460** |      **707** |
| Per item (103 owner sources)                           |                |                         |                      **4.47** |     **6.86** |

The extraction's model call also costs the ledger 7 rows per batch (reserve 1, settle 6), as a turn's
call does; the plan's recall budget does not count them. The item view's extraction read writes 0
rows (`ran()` > 0). The consumer's home read writes 0.

On preview the browser check's batch reported `rowsWritten: 13` on the `recall` meter, the same as
the replay.

## E2E

Five full runs of every suite on preview (77 tests: 73 before R1, counting `bf8d7dc`'s
removed-member journey, and 4 in `agent-recall.e2e.ts`), against one `preview:e2e` server:

| Run | Result              | Cause of each failure                                                                                                                                                                                                                                                             |
| --- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 76 passed, 1 failed | Not a flake: `thinking.e2e.ts` "an owner's chat turn shows as a plan thought" expected the usage list to hold only the turn's `plan` thought. Since R1 the message is also extracted, a second thought (`extract`) on the same ledger, which raced it. Fixed in the test (below). |
| 2   | 75 passed, 2 failed | The same test (run 2 had loaded it before the fix); and `submit-feedback.e2e.ts` "a submit button disables" (flake: the button was not found on `/app/settings/organisation`; its artefacts were overwritten by run 3).                                                           |
| 3   | **77 passed**       | —                                                                                                                                                                                                                                                                                 |
| 4   | **77 passed**       | —                                                                                                                                                                                                                                                                                 |
| 5   | 76 passed, 1 flake  | `organisation-settings.e2e.ts` "a name of nothing but punctuation is refused": the page's snapshot shows the URL name field back at its saved value and "Organisation details saved", so the field was filled before the page hydrated and hydration reset it. Not R1 code.       |

The two settings suites then passed 40 of 40 with `--repeat-each=5`. Both flakes are on
`/app/settings/organisation`, which R1 does not touch; under a full parallel run the extraction
consumer adds work to the same local Worker, which may make a hydration race there likelier. The
recall suite passed in all five runs and twice alone (4 tests, about 35 s).

Over the five runs and the browser check, the preview's `recall` meter logged 766 batches: 761
`extracted` (26 claims, 0 dropped) and 5 `refused` (`budget_used`, the zero-budget journeys), every
batch of one item, lag p50 13 ms, p95 38 ms, max 176 ms (the local Queue delivers a one-message batch
at once). No `extract:` retry or failure was logged.

## Browser check (preview, 2026-12-13)

Signed out, signed in as a new owner with OTP 111111 on http://127.0.0.1:4173, birthed Scout, sent
"I'm enrolled in COMP2041 Software Construction from 3 June 2026" from the page. The page showed
"Live", the reply streamed in (`writing…`) and settled. The message's item view read `extracted`
(version 1) with one claim: `enrolled-in` from the owner to `course:comp2041` ("COMP2041 Software
Construction"), valid from 2026-06-03, open, span 4–63 "enrolled in COMP2041 Software Construction
from 3 June 2026", trust `instruction`, confidence 90; the reply's item view read
`not_extracted: self`. The console had no errors or warnings. The `address-extract` consumer ran:
wrangler's log has the `recall` meter line (`outcome: extracted`, `items: 1`, `claims: 1`,
`nodes: 1`, `rowsWritten: 13`, `lagMs: 41`).

## Deviations from the documents

**A (the home's store).**

- `entity` is not rebuilt: it gains a nullable `id` (given when recall first names a node, under a
  partial unique index) and `hub`. A node only the structural graph has seen shows `id: 0`. Reason:
  a rebuilt table moved the turn's rows (models.md, "As built").
- `extraction.claims` holds claim **keys** (`[s, p, valid_from, id]`), so the item view reads each
  claim by its key.
- Re-extraction at a new version **replaces** the item's record (`ON CONFLICT DO UPDATE`) and adds
  its claims; it does not supersede the claims of the old version. Both versions' claims stay current
  until R2's backlog work decides how a new extractor version retires the old.
- A first claim about a node the graph saw first (in practice the owner) gives it an id: 2 rows once
  per home. The claim id counter shares the watermark's `meta` row (after the fix), so it costs no row of
  its own.

**B (the pipeline).**

- The `recall` meter's blobs are `['recall', kind, outcome, reason, model]` with the agent id as the
  index, not `[agentId, kind]`.
- `rowsRead` is 0 from the consumer: neither home call reports the rows it read yet.
- New predicates are not logged on the meter (models.md says they are). The evaluation set uses one
  (`tutors`, `based-on`); a real model will propose others.

**The coordinating session.**

- `read_thread`, read pointers, and `cites` moved to R2 (plan, "Moved to R2").
- The `extract` task's output cap is 4,096 tokens (20 items of mail).
- `extracted_ahead` remembers batches written back out of order, so the watermark stays contiguous.

**C (this proof).**

- The E2E journey "the first claim shows `supersededBy` and a closed `validTo`" asserts `validTo`
  10 July, not 14 July: a due date is a point event, closed on its own day from the start
  (E2E.md, "As built").
- The evaluation set's LMS notices and forum digests are mail from others, so they are `content` and
  R1 never extracts them. Every question rests on the owner's own words; the scorer reports R1's
  scope (owner sources) and all sources (as when `content` is turned on).

## Fixes C made to A's and B's code

- `agent-store.ts`: the comment on home migration 11 said `entity` is rebuilt; it now says it gains
  an id and `hub` and is not rebuilt. Comment only.
- `tests/e2e/thinking.e2e.ts` (B had added `extract` to its task list): "an owner's chat turn shows
  as a plan thought" now asserts the `plan` thought and the `extract` thought separately, and finds
  the plan row on the usage page by its text rather than taking the newest row. The extraction's
  thought on the owner's ledger is R1's contract (on the agent's key, inside its budget); the test
  had assumed a chat message makes exactly one.

No behaviour of A's or B's code was changed.

## Open items for Sam

1. **Recall rows: fixed (Sam, 2026-12-14).** The first proof run measured 4.47 rows per extracted
   item (6.86 handed on one at a time). Sam chose to fix before committing: the claim id counter
   moved into the watermark's row and the hand-on waits for 20 items or 10 minutes. Now 1.99 per
   extracted item at the spike's mix; an isolated fact-bearing message costs 12, and the evaluation
   set 4.41 in batches of 20 (see "Rows"). An item may now show `pending` for up to 10 minutes.
   Still possible later: drop a label's alias row when it equals the code.
2. **The quality gate was run on 2026-12-14 and is not met; the scorer needs fixing first.**
   - **First run: every answer empty.** Haiku 5.5 and Muse Ember both reason by default on
     OpenRouter, and a batch of 20 spent the whole 4,096-token allowance reasoning (finish
     `length`, 0 characters). The gateway passed that on as an empty answer. **Fixed:** the
     `extract` task asks for `reasoning: none` (a model whose reasoning is mandatory, such as Muse
     Ember, is asked again with `minimal`), and an answer cut off at the token limit is now a paid,
     retryable `truncated` failure that falls to the next model, never an empty answer.
   - **After the fix** (all 200 sources, `bun scripts/recall-eval.ts --model <id> --out …`; results
     in `eval-claude-haiku-5.5.json` and `eval-muse-ember.json`): Haiku 5.5 precision 8.3%, recall
     6.4%, 0 unreadable, 57.8 µUSD per item; Muse Ember 29.9% and 24.5%, 0 unreadable, 70.4 µUSD.
   - **Why so low: mostly the scorer.** It matches a claim only when its node keys equal the gold
     keys exactly (`assessment:comp2041-a2`), and the extraction prompt never tells the model that
     convention. Keys any model writes the same way score well (Haiku's `enrolled-in`, keyed by
     course code: 5 of 7); invented ones almost never match (Haiku's `has-assessment`: 0 of 31).
     **Recommendation:** match nodes by their aliases and labels (or resolve both sides through the
     home's `alias` table), state the key convention in the prompt, then re-run. Until then the
     figures say little about extraction quality.
   - Other tasks (`reply`, `plan`) still run at the model's default reasoning, so a long turn can hit
     the same limit; it now fails as `truncated` instead of replying with nothing.
3. **Deploy prerequisites** now include the Queue `address-extract` (consumer `max_batch_size` 1,
   `max_concurrency` 1, `max_retries` 3, in every wrangler config) and home migration 11, which runs
   on each home's next wake. Plus what stage 8 listed: the Queue `address-turns`, the Analytics
   Engine dataset `address_meters`, D1 `0013`–`0014` remotely. Each needs Sam's OK.
4. **Commit, push, and PR** of stages 8 and R1 are Sam's call.
5. The ledger's 7 rows per extraction batch are outside both the turn's and recall's budgets.

## What R2 must know

- **The read side is ready.** `resolve`, `claims`, `claimsAbout`, `tail`, and `dayBounds` are the
  store's reads, bounded and in scan-guard; acceptance question 1's claim steps read 47 rows. R2
  wraps them as tools in the turn's loop and adds `read_thread`, read pointers, `mention` rows, and
  `cites` (the tables exist; no migration).
- **Stage 8 differences 2, 3, 5, 7** (`handover.md`) are R2's: one relay per turn across steps, what
  a watcher sees during a tool loop, `cites` on the `approval` frame, and `opening`.
- **The backlog** (items at or before `recall_since`, and batches skipped for no key or budget) is
  R2's, newest first, behind the owner's "recall on". In R1 a skipped batch stalls
  `extracted_through`; its items, and later ones not written back ahead, read `pending`.
- **`content` extraction** is off with no switch; R2's owner settings add it per channel. The
  scorer's `all` scope is the figure to watch when it is turned on. The injection case
  (`stranger-waiver`) must stay `content` trust whatever the extractor says.
- **Re-extraction at a new version** does not supersede old claims (above): decide it before the
  first extractor change.
- **New predicates** reach the store unlogged; log them on the `recall` meter if the vocabulary is to
  be reviewed as models.md says.
- **The evaluation set** is the gate for every extractor or prompt change. Its matching rules are at
  the top of `tests/fixtures/recall/scorer.ts`. Questions name the gold claims they rest on, so R2 can
  score answers (not only extraction) by checking each cited span.
- **The rehearsal extractor** reads only a few sentence shapes (it misses "needs to be in by",
  "Deadline for", forums, asks, and drops); E2E relies on the shapes it reads.
