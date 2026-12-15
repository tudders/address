# Agents — session handover, recall R1 and models stage 1

Rewritten 2026-12-15 by the coordinating session, for a fresh session with no memory of this one. It
says where the work stopped and what to do first. What R1 built and measured, gate by gate, is in
[`r1-handover.md`](r1-handover.md); the design is in [`docs/`](docs/plan.md) ("R1, locked
2026-12-13" is R1's contract). Models stage 1 is in
[`features/models/stage1/docs/`](../../models/stage1/docs/plan.md), its seams in `contracts.md`.

## Where it stopped

Everything is committed, **pushed to both `main` and `feature/agents-and-places`** (Sam's call while
the app is in testing), and **deployed** to `https://address.sam4023.workers.dev` (version
`8ef5db2a`, 2026-12-15; the code in `dba7784`, and `48193f7` changed only an E2E expectation).

| Commit    | What                                                                                               |
| --------- | -------------------------------------------------------------------------------------------------- |
| `dba7784` | **Models stage 1**: each key's models come from its provider; tools and web search in the contract |
| `48193f7` | E2E: the cheapest model leads the default when the provider's list fails                           |

Two files are dirty and must **not** be committed as they are: `.dev.vars.example` (Sam's real
OpenRouter key on its last line; see "Open, for Sam", item 1) and `docs/behavioural_examples.md`
(Sam's own notes, his to commit).

## What models stage 1 is, in one paragraph

`ai.generate` is a shared contract in `integrations/domain/ai-generate.ts`: every provider
implements `models.list` (every model it can converse with, in the app's terms, plus the provider's
original entry) and `chat.converse` (now with `tools`, `toolChoice`, `webSearch` in, and
`toolCalls`, `citations`, `usage.searches` out). `thinking` names no vendor (`architecture:check`
fails if it or composition does). It reads the agent's key's list through the `ModelCatalogue` port
(KV `MODELS_KV`, `models:v1:<connectionId>`, fresh 6 hours, stale copy kept 7 days as the fallback;
a revoked key's list is forgotten) and keeps only **selectable** models: text in and out, tools, and
native web search (Sam, 2026-12-14: every model must be able to do both). That is 100 of
OpenRouter's 367 conversable models today, and no free one. Default routes are a rule over the list,
**cheapest first** (input, then output price), a tie going to the provider's general quality figure;
economy tier for everyday tasks, standard or flagship for `reason`; a second maker among the
fallbacks (Sam, 2026-12-15, after quality-first put everyday work on a model ten times Haiku's
price). Reasoning is fitted to what each model accepts (`fitReasoning`), replacing the old "retry
with `minimal`" hack. The Thinking page has a picker (search, tiers, badges, full detail); the agent
page has a no-key banner and a "No key" badge on its Models and budget link. E2E uses two
test-only providers (`test-models-a`, `-b`, loadable only when `APP_ENV=test`).

## Proof at the last commit

| Gate                                       | Result                                                                                                                                |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| Unit                                       | 1,712 tests in 130 files (one `rows-per-turn` test timed out once at 5 s in a full run; passes alone)                                 |
| `bun run check`, `bun run lint`            | 0 errors; lint clean, `architecture:check` included                                                                                   |
| E2E                                        | 87 of 87 (86 in the full run plus the fixed scenario re-run with its file: 9 of 9)                                                    |
| Live, Sam's key (before cheapest-first)    | `models.list` 367, 100 selectable; a forced tool call returned; web search returned citations and `usage.searches` (streamed and not) |
| Browser on preview (before cheapest-first) | 390 px and desktop: banner, picker (100 models), detail, save, a chat reply; 0 console errors                                         |
| Recall eval, `meta/muse-ember`             | precision 97.8%, recall 92.6%, about 1 cent                                                                                           |
| Production                                 | Deployed; `/` and `/login` 200, `/app` 303. Not yet exercised with a key                                                              |

## What R1 is, in one paragraph

Every owner message, owner mail, instructing webhook, and action's reply is extracted after it
arrives, on the agent's key, into claims that cite the exact words they came from. The home hands
items to the `address-extract` Queue when 20 are waiting or the oldest has waited 10 minutes; the
consumer (`composition/extract.ts`, internal route `/hooks/extract`) makes one model call per batch
and writes back once. `GET /api/agents/<id>/inbox/<itemId>` shows each item's `extraction`:
`extracted` with its claims and spans, `pending`, or `not_extracted` (`self`, `content`, or
`backlog` for history from before recall). The turn is untouched: 31 and 40 rows, same frames.
Recall writes 1.99 rows per extracted item at the spike's mix, on its own `recall` meter. R2 (recall
in the turn) uses none of this yet.

## R1's proof (2026-12-14)

| Gate                                  | Result                                                                                   |
| ------------------------------------- | ---------------------------------------------------------------------------------------- |
| Unit                                  | 1,563 tests in 118 files (R1's proof also ran `SCAN_GUARD=full` green)                   |
| `bun run check`, `bun run lint`       | 0 errors; lint clean, `architecture:check` included                                      |
| E2E (after `aed0eee`)                 | 77 of 77 green, re-run before the push                                                   |
| Browser on preview (before `aed0eee`) | Enrolment extracted with its span; reply live; no console errors; the Queue consumer ran |
| Acceptance question 1                 | 47 rows read (budget 100)                                                                |
| Quality gate (≥ 95% / ≥ 85%)          | **Not met; not yet a fair measure** (below)                                              |

`aed0eee` changed only the thinking and integrations model path and the eval harness; its unit
tests, lint, and E2E ran after it; the browser check was not re-run.

## The evaluation, and the gateway bug it found

Sam's key (disposable, capped) is in `.env`, which Bun loads; `bun scripts/recall-eval.ts --model
<id> --out <file>` runs all 200 sources in 10 calls for about 1.5 cents. A model outside the
catalogue is priced from OpenRouter's public list for that run only (owners still cannot route to
it). `--dump <dir>` writes each raw answer.

1. **First run: every answer empty.** Haiku 5.5 and `meta/muse-ember` reason by default on
   OpenRouter (Haiku adaptively: none on a tiny prompt, all 4,096 tokens on a batch of 20). Each
   batch ended `finish_reason: length` with 0 characters, and the gateway passed that on as an
   answer. In production that is four paid retries per batch and then nothing.
2. **Fixed in `aed0eee`.** `TaskProfile.reasoning` (`extract`: `none`) goes down as
   `ModelRequest.reasoning` → `chat.converse` `reasoning` → OpenRouter `reasoning: { effort }`.
   `reasoning: minimal` does **not** stop Haiku reasoning; only `none` does. Muse Ember refuses
   `none` with a 400 ("Reasoning is mandatory"), so the OpenRouter provider asks once more with
   `minimal`. An answer that stops at the limit is now `truncated`: a failure with its reported
   cost, retryable, so `think` falls to the next model.
3. **After the fix:** 0 unreadable for both. Haiku 5.5: precision 8.3%, recall 6.4%, 57.8 µUSD per
   item. Muse Ember: 29.9%, 24.5%, 70.4 µUSD. Results: `eval-claude-haiku-5.5.json`,
   `eval-muse-ember.json`.
4. **Why the scores were low: the prompt, not the scorer.** The raw answers (`--dump`) showed one
   model naming COMP2041 Assignment 2 four ways in one run (`comp2041assignment2`,
   `comp2041-assignment2`, `comp2041-assignment-2`, `assignment2`). The home stores each as its own
   node, so that is a product defect, and a scorer that matched by label would have hidden it. The
   prompt now gives one key form per kind and defines each predicate's direction and `from`; its
   examples use courses the evaluation set never names, so the score is not inflated by copying
   them. The scorer stays strict. After the change: off-convention keys fell to about one per run,
   and Muse Ember reached 83–90% precision, 71–76% recall (figures in `docs/plan.md`).

## Open, for Sam

1. **A real OpenRouter key is in `.dev.vars.example`**, a tracked file (its last line). Not
   committed; never `git add -A` without excluding it. Remove the line; `.env` is enough.
2. **Web search is expensive.** On the live proof one search call pulled 21–29k prompt tokens and
   cost $0.04–0.06 (including $0.01 per search). Nothing in a turn searches yet; when R2 or later
   gives a turn search, budget for it (a per-turn cap, or `maxResults`).
3. **Recall quality.** Muse Ember (paid) scores 97.8% / 92.6%. Muse Ember 1.1 (free) can no longer
   be chosen: it has no native search. Under cheapest-first, `extract`'s default on OpenRouter is
   whichever selectable economy model is cheapest (Haiku 5.5 and Muse Ember tie at $0.10/$0.50; the
   quality figure picks Haiku, which scored about 82% / 76%). An owner can choose Muse Ember for
   `extract` on the Thinking page; the evaluation (`bun scripts/recall-eval.ts --model <id>`) is how
   to choose on evidence. Left: `tutoring` for `tutors`, the ambiguous quiz, the `based-on` claim.
4. **`reply` and `plan` still reason at the model's default.** They fail as `truncated` instead of
   answering nothing, but a failed turn is a failed turn. Decide per task whether to set `reasoning`.
5. **Check CI on `main`** for `dba7784` and `48193f7` (no `gh` or GitHub connection this session).
   `preview:e2e` now passes a fixed test `INTEGRATION_CREDENTIAL_KEY`, so CI's E2E can connect the
   test providers.
6. **Still unanswered from stage 8:** the socket under `bun run dev` (recommendation: accept
   polling in dev; `preview` is where live chat runs).
7. **Uncounted rows:** each extraction batch writes 7 rows to the thinking ledger, in no budget.
8. **Small UI items from the browser check:** the list names the provider by id ("openrouter"), not
   its display name; at 390 px the agent page's "Models and budget" link and its badge wrap onto
   three lines; the `~…-latest` aliases are selectable in the picker (they are only kept out of
   defaults).
9. **A failed refresh within 6 hours reads as fresh.** The kept list is "fresh" until it is 6 hours
   old, so a refresh that fails says so in the alert, but the status line shows the normal
   "refreshed" time.
10. **Test providers answer `extract` in plain text**, so the E2E server logs `extract: unreadable`
    for keyed agents. Harmless; noisy.

## What to do first in a fresh session

1. `git log --oneline -3` and `git status`: the tip matches `origin/main`; only `.dev.vars.example`
   and `docs/behavioural_examples.md` are dirty. Ask Sam whether the key line is gone.
2. R2 is in progress: see [`docs/plan.md`](docs/plan.md), "R2" (being locked 2026-12-15). R2 adds
   the recall tools and the bounded tool loop in the turn, on native tool calls (every selectable
   model now supports them), and takes over what R1 moved to it: `read_thread`, read pointers,
   `cites`, owner settings (recall on, `content` per channel), and the backlog. Stage 8 differences
   2, 3, 5, and 7 in [`handover.md`](handover.md) are R2's.
3. The Expo app's contract is `docs/neon/expo-client.md`; keep it current with every API change.

## Working in this repo

- **Building with agents.** Sam asked for stages to be built with agents: contracts first, then
  builders with disjoint file ownership in one working tree, proof last. Only the proof workstream
  starts a server; no builder commits, deletes, or installs. R1 ran as contracts → A (home) and B
  (extraction) in parallel → C (proof); the coordinator relayed contract changes between them.
- **No agent worktrees.** Builders never commit, so never launch them with `isolation: "worktree"`.
  Claude Code removes a worktree only when the agent left it unchanged, so every builder that edits
  files leaves a full copy of the repo behind. Four such copies from 9 December sat in
  `.claude/worktrees/` for a week (1,884 untracked files, flagged in three handovers) until Sam
  had them deleted on 2026-12-14; their work had gone into `3852680` and `e91292e`. If a worktree
  is ever unavoidable, end the stage with `git worktree list`, and land or remove every one before
  the handover. `.claude/worktrees/` is in `.gitignore`, which hides leftovers but does not remove
  them.
- **Confirm first** (Sam's standing rules): commits, pushes, deletions, dependency changes, deploy
  and environment files. Never push to `main`. Never edit `.env`.
- **The `extract` hand-on waits** up to 10 minutes outside tests. `preview:e2e` sets
  `EXTRACT_HANDON_MS=0`; under `bun run preview` an item stays `pending` until 20 wait or 10
  minutes pass.
- **Reasoning models:** a token cap is not an answer length. Check `finish_reason` and reasoning
  tokens (`usage.completion_tokens_details.reasoning_tokens`) before blaming a prompt.
- A hook may block the Read tool on code files; use the codebase-memory MCP, or `cat`.
- Python on Windows writes CRLF unless files are opened with `newline=''`.
- vitest leaves `miniflare-*` temp folders (the global teardown removes them); do not run the full
  suite more often than needed.
- Stop every wrangler and workerd for this repo before restarting the preview; a second
  `preview:e2e` can half-delete `.svelte-kit-output`. The Playwright MCP browser keeps its profile:
  sign out before a fresh check.
