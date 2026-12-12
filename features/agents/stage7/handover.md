# Agents — handover to stage 7

Written 2026-12-12, at the end of stage 6. Read this first, then [`NEXT.md`](../NEXT.md) (row 7),
then the reviews it cites. Stage 7 has no locked documents yet: write `stage7/docs/` (plan,
behavioural, models, E2E) before code, as stages 1–6 did.

## Stage 7 in one paragraph

**Mail and webhooks instruct.**

- **Trigger:** owner mail to the owner's issued address, and a signed webhook, start the same turn as
  chat, through the same turns Queue and consumer.
- **Webhooks are issued like addresses:** several per agent, each recording `givenTo`; trust
  `content` by default, scoped `instruction` as an opt-in; a timestamped signature against replay;
  each revocable on its own.
- **One arrival, one turn:** a webhook is verified and arrives in one home call, and email admission
  is re-checked inside `arrive`. A second delivery path for the same message keeps its own `via`
  edge, never upgrades trust, and never starts a second paid turn.
- **Replies go to chat.** No outbound mail yet.

Live chat comes in stage 8.

## Where stage 6 left things

| Area             | State                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Code             | Built and verified on `feature/agents-and-places`, **not committed**: workstreams A (places), B (turn pipeline), C (the home), and D (proof) are all in the working tree.                                                                                                                                                                                                                                                                                                                                                                                |
| Checks           | 826 unit tests in 82 files pass. svelte-check: 0 errors, 0 warnings. `bun run lint` (Prettier, ESLint, `architecture:check`, database check) passes. Full E2E: 52 of 52, four runs in a row, with no flake. The browser check on preview covered chat to forum, the trail link to the forum, two deliberate posts, a public forum granted by keyboard, a member's view with no buttons, a revoke, the old label URL, and an outsider's 404; the console had no errors from the app. See [`stage6/docs/plan.md`](../stage6/docs/plan.md), "Measurements". |
| Measured         | 41 home rows and 12 ledger rows per completed forum creation (53 combined, against the old 15-row trigger), 172 KB home and 60 KB ledger, $0 owner-paid in rehearsal, about 55 µUSD estimated platform-paid. Stage 9 has since cut this to 36 + 9 for a new agent's first forum turn and 33 + 7 for a later one (below).                                                                                                                                                                                                                                 |
| Production       | Stages 4, 5, and 6 are not deployed. D1 migration `0012` is applied remotely; `0013` (place labels per organisation) and `0014` (`agent_listing.birth_key`) are **not**. The Queue `address-turns` and the Analytics Engine dataset `address_meters` do not exist yet in the account and must be created before the deploy, or `wrangler deploy` fails on the bindings.                                                                                                                                                                                  |
| After the deploy | Open the production agent once. Its home is then adopted, and lazy adoption (`ownerOf` in `createAgentHomes`) can be removed. Home migration 7 (actions, approvals, `self`) and place migration 2 run lazily on each object's next wake.                                                                                                                                                                                                                                                                                                                 |
| Agent keys       | No production agent has a key chosen. Production has no fake model, so until an owner picks a key on the thinking page, every production turn is refused `no_key` ("No key chosen"), and nothing acts.                                                                                                                                                                                                                                                                                                                                                   |

## Stage 9 changes

Stage 9 (row diet and ledger, measured) was built after stage 6 and before stage 7. It changes what
stage 7 builds on; read [`stage9/docs/`](../stage9/docs/plan.md) for the detail.

- **Watermark turns.** A chat turn writes no `turn` outbox row. The home's alarm sends each member's
  `delivered` chat message to the Queue, oldest first, and then marks it `thinking`; that mark is
  the durable record that it was handed on. The position is held in memory and read back from the
  item table after a cold start. A crash between the send and the mark sends the message again;
  `turnContext` now takes the Queue attempt and gives a duplicate delivery of the same or an
  earlier attempt nothing to do, so the model is called once (in memory; after an eviction the
  duplicate is caught at `propose`, as in stage 6). `turn` rows written before the migration are
  delivered once through the outbox. The outbox stays for `listing` and `action` items.
- **Item-id redelivery.** An item that arrives with a sender's id (`clientId`, `Message-ID`, a
  webhook delivery id) gets the id `itemIdOf(author, externalId)` (`domain/item.ts`), so the
  redelivery check is one point read. Items stored before the migration keep their ids and are
  found through `item_legacy_external_idx`, a partial index bounded by `meta.legacy_items_through`.
  Item ids no longer sort by time; nothing may sort items by id.
- **`arrive` and `arrivedAs` are async** (the id is hashed before the transaction). The RPCs
  already returned promises, so callers did not change, but stage 7 code inside the home must
  `await` them.
- **Entities on first sight.** An entity row is written when its key is first seen and again only
  when its label changes. `lastSeen` and `items` are computed when an item is viewed.
- **Home migration 8** drops `item_external_idx`, adds the partial legacy index, and records the
  bound. **Ledger migration 5** rebuilds `reservation`, `usage`, and `pending_report` as
  `WITHOUT ROWID`. Both run on each object's next wake. The rollup has no migration; a report
  upserts each total in place. `receipt`, `item`, and `action` can never be rebuilt (foreign-key
  parents; `scale.md` rule 14), so choose stage 7's new tables' keys before they ship.
- **The `report` meter stream.** Each ledger alarm run that reports writes one point
  (`"stream":"report"` in the preview log): ledger rows, rollup rows, `setAlarm` calls, and days
  taken, stale, or failed. The `interaction` point is unchanged. The home's own `setAlarm` is still
  not metered.
- **Measured.** Plain turn 24 home + 7 ledger; forum turn 33 + 7 (36 + 9 as a new agent's first
  message); waiting for approval 31; granted action 26; mail 10 once its keys are known (12 at first
  sight); upkeep 4 per turn plus one `setAlarm`. The row trigger is now 31 per plain turn and 40 per
  action (Sam, 2026-12-12).

## What stage 7 plugs into

| Seam              | Where                                                                                                                                                                                                                  | Note                                                                                                                                                                                                                                                                                                                                               |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Starting a turn   | The turn watermark in `deliver-outbox.ts` (`handOnTurns`): the alarm reads `turnsPending` from `agent-store.ts`, sends each member's `delivered` chat message to `Turns.begin` (`queue-turns.ts`), then `markThinking` | Since stage 9 there is no `turn` outbox row (see "Stage 9 changes"). The pass reads only chat items (`locale = 'chat:owner'`). Stage 7 extends the same pass to `instruction` arrivals: a second bounded read for them, the same send-then-mark order, and the arrival's own status as the durable mark. Never write an outbox row per turn again. |
| The Queue message | `parseTurnMessage` in `queue-turns.ts`: `{ v: 1, kind: 'turn' \| 'action', agentId, messageId \| actionId, homeRows }`                                                                                                 | A pointer, never the body. An arrival can reuse `kind: 'turn'` with the item id as `messageId`, if `turnContext` learns to build a context for a non-chat item.                                                                                                                                                                                    |
| The consumer      | `composition/turns.ts` (`consumeTurn`, `runTurn`, `runAction`), `/hooks/turns`, `queue()` in `worker.js`                                                                                                               | Channel-blind except for the meters: `MeterChannel` is `'chat'` only. Add `'mail'` and `'webhook'`.                                                                                                                                                                                                                                                |
| What a turn reads | `turnContext` in the home (`agent-store.ts`); `TurnPart`, `isTainted` in `domain/turn.ts`                                                                                                                              | Nine chat messages before the message, plus it, plus up to three non-chat items between chat messages. A mail-started turn needs its own selection rule; decide it before code (decision 3 below).                                                                                                                                                 |
| The root rule     | `propose` refuses `content_root`: the turn's root must be an `instruction`                                                                                                                                             | A `content`-trust webhook (the stage 7 default) can therefore never act. It can only be read by a later owner turn, which is then tainted (rule 5b).                                                                                                                                                                                               |
| Authority         | `checkAuthority` (`agents/application/check-authority.ts`) over the `Memberships` port, one `first-primary` D1 row                                                                                                     | Reuse for mail: the initiator is the member whose verified address sent it, re-checked at execution. This is what closes the 60 s member-address KV lag.                                                                                                                                                                                           |
| Webhooks          | `src/routes/hooks/agents/[agent]/+server.ts` → `agents.receiveHook`; `domain/hook.ts`                                                                                                                                  | One secret per agent today, trust fixed at `instruction`. Stage 7 replaces it with issued hooks (model them on `mail-address.ts` and the addresses routes).                                                                                                                                                                                        |
| Mail              | `email()` in `worker.js` → `/hooks/mail` → `arrive`; `domain/email.ts`                                                                                                                                                 | Stage 5 made only Cloudflare-vouched, single-sender mail an owner's. Admission must be re-checked inside `arrive`, not only before it.                                                                                                                                                                                                             |
| Approvals         | `Approval` in the home; `decideApproval`; `agent-approvals.svelte`; `POST /api/agents/<id>/approvals/<approvalId>`                                                                                                     | Unchanged by channel. A mail- or webhook-started action that waits uses the same contract.                                                                                                                                                                                                                                                         |

## Decisions to take before locking `stage7/docs/`

1. **Webhook trust.** Recommendation: issued hooks like issued addresses, `content` by default,
   `instruction` only as an explicit, scoped opt-in (which tools, which places), with a timestamped
   signature and a replay window of five minutes.
2. **Migrating the existing hook secret.** Each agent has at most one secret with `instruction`
   trust today. Recommendation: migrate it to one issued hook with `givenTo: 'legacy'` and
   `instruction` trust, so nothing an owner set up stops working, and say so on the agent page.
3. **What a mail-started turn reads.** Recommendation: the mail item itself as the instruction, plus
   the last few chat messages as context (owner chat is `instruction`, replies `self`), and nothing
   else from the inbox. Quoted history inside the mail body stays part of that one item.
4. **Reply by email.** Recommendation (unchanged from `NEXT.md`): reply in chat only in stage 7.
5. **Per-channel budgets.** Recommendation: none yet; the agent's daily budget covers every channel.
   Add a per-hook daily turn cap if a webhook can be `instruction`.

## Acceptance cases stage 7 must prove

- Owner mail to the owner's address, authenticated, saying "Create a forum called Allotment Swap",
  creates it once, and the reply appears in chat.
- The same mail redelivered (same `Message-ID`) is one item, one turn, one model call.
- The same message by mail and by chat keeps two `via` edges, never upgrades trust, and starts one
  paid turn.
- A `content` webhook never acts: its turn, if any, refuses `content_root`.
- An `instruction` webhook within its scope acts; outside its scope it waits for approval or is
  refused.
- A replayed webhook (old timestamp, or the same signature twice) is refused and stores nothing.
- A revoked hook is refused, and its earlier items stay.
- A member removed after mailing an instruction is refused at execution.
- The meters report `channel: mail` and `channel: webhook`.

## Known issues and gotchas

- **Nothing is committed.** Stage 6 is the whole working tree. Commit it (with Sam's OK) before
  stage 7 starts, so the stages stay separable.
- **Deploy prerequisites.** Migrations `0013` and `0014` are unapplied remotely. The Queue
  `address-turns` and the dataset `address_meters` must be created before deploying. Stages 4–6 are
  undeployed. Each needs Sam's OK.
- **Stale worktrees.** `.claude/worktrees/` still holds four detached worktrees from earlier agent
  sessions (`agent-a2e12df53a5d7137c`, `agent-abf47935e6a2ca062`, `agent-adfa5804eb99b78ea`,
  `agent-afc4d918cf9a67153`). They are now in `.prettierignore`, so `bun run lint` passes, but they
  still take disk space and confuse searches. Removing them (`git worktree remove`) needs Sam's OK.
- **The row budget.** Stage 9 cut a turn to 24 + 7 rows (plain) and 33 + 7 (forum). The trigger is
  now 31 rows per plain turn and 40 per action, home and ledger combined (Sam, 2026-12-12). Stage 7
  must not push a mail- or webhook-started turn past it: check `rows-per-turn.test.ts` and add a
  mail-turn case there. The cursor's `rowsWritten` counts index entries, so every new index costs a
  row per write.
- **The authserv-id: resolved (2026-12-12).** The coordinator read the one production email stored
  so far (read-only). Cloudflare's `Authentication-Results` names `mx.cloudflare.net`, which matches
  `cloudflareAuthServId` in `domain/email.ts`, so production owner mail can be vouched for. The same
  message also carries a sender-side `Authentication-Results` from `mx.microsoft.com`; the code
  reads only the topmost header and only when Cloudflare wrote it, so that one is correctly ignored.
- **Approvals are not polled on the page.** The list is read when the agent page loads; a new
  approval appears only after the next navigation. Chat does poll. Stage 8 pushes both live.
- **The wire carries reason codes.** A revoked action's `reason` on the approvals API is
  `approval_revoked`, not the words "An admin declined this."; the words appear in chat replies.
  Clients map codes to words.
- **A label link can open another organisation's public place.** `/app/places/<label>` resolves the
  viewer's own organisation first, then a public place with that label elsewhere. That is by design
  (public places are public), but the local database outlives runs, so E2E uses unique labels when
  asserting a 404. A leftover public `allotment-swap` (by `agent:wren-fc`) is in the local database.
- **Parallel sign-in flake: not reproduced.** Four full parallel runs (208 tests) passed. A bounded
  look ruled out the rate limiter: under `APP_ENV=test` the email OTP plugin's rules, including
  `/sign-in/email-otp`, are raised to 1,000 a minute, so a 429 is very unlikely even with every
  request in one shared bucket (wrangler dev sends no client IP header, which Better Auth logs once).
  The message "sign-in is temporarily unavailable" is what `otpVerificationErrorMessage` shows for
  any status other than 400 or 401, so the failure was most likely a 5xx during verification (D1
  write contention in the first-sign-in organisation hooks). If it recurs, capture the status from
  the trace before changing anything.
- **The thinking state is hard to see.** With the fake model a turn settles in under a second, so the
  chat rarely shows `thinking`. A real model makes it visible.
- **Tooling in this environment:**
  - A hook blocks the Read tool on code files: use the codebase-memory MCP, or `cat`, for reading.
  - Python on Windows writes CRLF unless files are opened with `newline=''`; Prettier fixes it.
  - Stopping the preview's background task can leave `workerd.exe` listening on 4173; stop it by
    the port's owning process.
  - The Playwright MCP browser keeps its profile between sessions; sign out before a fresh check.

## Not done in stage 6, by design

- Turns started by mail or webhooks; issued webhooks with trust levels.
- Live chat, streaming, and pushing approvals live (stage 8).
- Native tool calling; tools beyond `create_forum` and `post`.
- A separate `agent: approve` permission; approval expiry.
- An allowance per chain of actions (stage 11); search-based discovery (stage 12).
- Re-dispatching an action left `ready` after every Queue retry failed; a dead-letter queue.

See [`stage6/docs/plan.md`](../stage6/docs/plan.md).
