# Agents — handover to stage 8

Stage 8 (live chat) already has its four documents under [`docs/`](docs/plan.md). They were written
before stage 7 was built, against stage 7 **as designed**. This handover says what stage 7 actually
built, and lists each place where the stage 8 documents assume something different.

**Resolved 2026-12-12.** Every mismatch below is resolved in the stage 8 documents, which now build
on stage 7 as built (`c187e92`) and the scan fixes (`9ebd55f`, home migration 10). Stage 7's
behaviour was kept in every case; nothing in stage 7 changes. The list of resolutions is
[`docs/plan.md`](docs/plan.md), "Reconciled 2026-12-12"; the "Resolved in" table below says where
each one landed.

## Where stage 7 left things

- **Built 2026-12-12, committed since** (stage 7 is `c187e92`; the scan fixes, `9ebd55f`). Stages
  4–7 and 9 are on `feature/agents-and-places`; none is deployed.
- **What exists.** Owner mail and `instruction` webhooks start the same turn as chat, through the
  stage 9 watermark's arrival pass (`deliver-outbox.ts`, `handOnArrivals`). Replies go to the chat
  with `answering`. Hooks are issued, listed, and revoked at `/api/agents/<id>/hooks`; deliveries go
  to `/hooks/agents/<id>/<hookId>`, signed as Standard Webhooks v1. `POST /api/agents/<id>/hook`
  answers 410 `gone` to every caller. Home migration 9 adds the `hook` table. See
  [`stage7/docs/models.md`](../stage7/docs/models.md), both "As built" sections.
- **Measured** (preview meter and replay agree, later turns): mail plain 24 + 7 = 31, mail forum
  33 + 7 = 40, webhook plain 21 + 7 = 28, webhook post 30 + 7 = 37. A sender's or a hook's first turn
  writes 1–2 more rows (entities seen first: mail plain 26 + 7 = 33). A webhook turn refused out of
  scope writes 29 + 7 = 36, because the refusal is told in chat. Details in
  [`stage7/docs/plan.md`](../stage7/docs/plan.md), "Measurements".
- **Checks.** 1,050 unit tests, `bun run check` 0 errors, 62 E2E tests (five full runs; see "Known
  issues" for two flakes and the lint note).

## What stage 7 changed that the stage 8 documents assumed

Each row names the stage 8 text, what stage 7 built, and what stage 8 must do.

| #   | Stage 8 says                                                                                                                                                                          | Stage 7 built                                                                                                                                                                                                                                                                                    | What to change in stage 8                                                                                                                                                                                                   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `AgentOpening.hooks` is `[]` unless `canManage`; behavioural "A member sees no admin data … her page's first read returns no hooks" (`models.md` §`opening`, `behavioural.md` l. 40). | Every member sees the hook list (to whom, trust, scope, cap, URL), never a secret. `GET /api/agents/<id>/hooks` answers any member; only issue and revoke need `agent: manage`. The page loads `hooks()` for everyone and hides the controls (stage 7 E2E "Members see, admins change").         | Either load `hooks` for every member in `opening` (matches stage 7), or decide that members no longer see hooks and change the stage 7 route and page too. Recommendation: keep stage 7's rule; the list carries no secret. |
| 2   | `AgentOpening.hooks: readonly (IssuedHook & { turnsToday; lastDeliveryAt })[]`.                                                                                                       | That shape is named `ListedHook` (`ports/agent-homes.ts`), and `hooks(key, cursor, limit)` answers `Page<ListedHook>` (newest first, revoked included).                                                                                                                                          | Use `ListedHook`; decide whether `opening` returns the first page with its `next`.                                                                                                                                          |
| 3   | `AgentOpening.legacyHook: { createdAt; revokedAt } \| null`, read with `legacyHook()` when `canManage`.                                                                               | `legacyHook(key)` answers `LegacyHook`, **with `secret`**. The page does not call it at load: the legacy hook already appears in `hooks()` as id `legacy` (scheme `legacy`, trust `content`), and its secret is fetched on demand from `GET /api/agents/<id>/hook` by an admin's "Show secret".  | Drop `legacyHook` from `opening`, or strip `secret` before it leaves the home. Never put `LegacyHook` on the wire as is.                                                                                                    |
| 4   | Publish table: `propose` → refused appends "the root at `refused`"; `settle` appends "the root (if chat) … then the reply" (`models.md` §"Publish after commit").                     | On an **arrival root** (mail, webhook), a refused or failed `settle`, and a `propose` refused at the gate (`outside_scope`, …), also write a **reply** (the reason, `self`, with `answering`), caused by the refusal receipt. The root itself is not in the chat feed.                           | Add rows: `propose` → refused on an arrival root appends the reply; `settle` refused or failed on an arrival root appends the reply.                                                                                        |
| 5   | `settle` publishes "the root (if chat)".                                                                                                                                              | `Settled.message` for an arrival root is that arrival as a `Message`, and `Message` has **no `channel`** field.                                                                                                                                                                                  | Decide "if chat" inside the store from the root row's `channel`, not from the `Settled` value; or add `channel` to `Message`.                                                                                               |
| 6   | Token frames carry `causeId` only; behavioural "Answering mail (stage 7)": the preview appears "headed 'Answering your email …'" (`behavioural.md` l. 75).                            | A reply to an arrival has `causeId` = the arrival's item id, which is **not** in the chat feed, and the header comes from the reply's `answering` (`{ channel: 'email' \| 'webhook', label }`: the mail's subject, or the hook's `givenTo`), which exists only once the reply is stored.         | The client cannot head a preview from a `token` frame. Add `answering` to the `token` frame (the home knows the root), or show an unheaded preview until the `message` frame lands, and amend the behavioural example.      |
| 7   | `firstTokenMs`: "From the root's `receivedAt` to the first `stream` call" (`models.md` §Meters).                                                                                      | `TurnContext.message` is `{ id, author, receiptId, trust, channel }`: no `receivedAt` or `createdAt`. The consumer's `latencyMs` runs from when it started the turn.                                                                                                                             | Add the root's received time to `TurnContext.message`, or measure from the consumer's start and say so.                                                                                                                     |
| 8   | `TurnContext { …stage 7; live }`.                                                                                                                                                     | Stage 7's `TurnContext` is `{ agent, message (with channel), initiator, parts, tainted, action, meter }`; `initiator` is `member`, `address` (`person:`), or `hook` (with `revoked`).                                                                                                            | No conflict; name the fields when the document is locked.                                                                                                                                                                   |
| 9   | The `approval` frame carries `ApprovalEntry` (shown in the UI as who asked).                                                                                                          | `action.initiator` is now `user:<id>`, `person:<email>`, or `hook:<hookId>`. Stage 7 plan decision 5 says the approvals view shows a mail sender's address or the hook's `givenTo`.                                                                                                              | The live approval card must render all three initiator kinds.                                                                                                                                                               |
| 10  | "Every home write that changes the chat feed …" lists `post`, `markThinking`, `settle`, `propose`, `complete`, `resolveApproval`.                                                     | Stage 7 adds home writes that do **not** touch the chat feed: `admit`, `arrive` (now with `via` and the admission re-check), `receiveHook`, `issueHook`, `revokeHook`. `markThinking` also moves arrival roots (1 row, no `seq`): those must publish nothing.                                    | Say explicitly that these publish nothing, and that `markThinking` publishes only a chat root.                                                                                                                              |
| 11  | Meters: "`interaction` … `…stage 7`".                                                                                                                                                 | `InteractionPoint` fields are unchanged from stage 9 except `channel: MeterChannel` (`'chat' \| 'email' \| 'webhook'`). `security` gained gates `blocked_outside_scope`, `arrival_refused` (with a reason), `hook_cap`, `second_path`, `trust_not_upgraded`, via `arrivalPoint()`.               | No conflict. When `liveCalls` joins `estimatePlatformCost`, keep `channel` on the point so live cost can be split by channel.                                                                                               |
| 12  | "Builds on stage 7 as designed in `stage7/docs/`".                                                                                                                                    | Home RPC names as built: `admit(addressId, seen)`, `arrive(arrival)`, `receiveHook(input)`, `issueHook`, `hooks(cursor, limit)`, `revokeHook(hookId, change)`, `legacyHook()`; `rotateHook` and the `HookVerifier` port are gone. The wire `Message` always carries `answering` (null for chat). | Read `stage7/docs/models.md` "As built" for the exact shapes; any stage 8 client fixture of a `Message` needs `answering`.                                                                                                  |

### Resolved in

| #   | Resolution                                                                                                             | Where                                                                                                           |
| --- | ---------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| 1   | Kept stage 7's rule: `opening` returns hooks to every member and takes no `canManage`. No security reason to hide them | plan decision 9; models `AgentOpening`; behavioural "A member sees hooks, never a secret"; E2E approval journey |
| 2   | `hooks: Page<ListedHook>`, first page with `next`; every slice is its route's `Page`                                   | models `AgentOpening`                                                                                           |
| 3   | `legacyHook` dropped from `opening`; the secret stays on the admin-only route; `LegacyHook` on no page type or frame   | plan decision 9; models `AgentOpening`; behavioural "Never"                                                     |
| 4   | Publish every row given a `seq`: arrival replies (answer, refused or failed `settle`, gate refusal) are published      | plan decision 5; models "Publish after commit"; behavioural "A refused arrival is told in chat"                 |
| 5   | The store decides from the row it wrote; `Message` gains no `channel`                                                  | plan decision 5; models "Publish after commit"                                                                  |
| 6   | `answering` added to `TurnContext`, `StreamChunk`, and every `token` frame (0 rows)                                    | plan decision 4; models Frames, `TurnContext`, relay; behavioural "Answering mail", "Answering a webhook"       |
| 7   | `TurnContext.message.receivedAt` from the root row already read (0 rows); `firstTokenMs` runs from it                  | plan decision 13; models `TurnContext`, Meters                                                                  |
| 8   | `TurnContext` fields named as built (in `domain/turn.ts`)                                                              | models `TurnContext`                                                                                            |
| 9   | `initiatorLabel` renders all three initiators, list and live card; the frame carries `ApprovalView`                    | plan decision 18; behavioural "Who asked, on a live card"                                                       |
| 10  | Stage 7's feed-free writes, `markThinking` on an arrival, and the arrival pass publish nothing                         | plan decision 5; models "Writes that publish nothing"                                                           |
| 11  | `liveCalls` kept beside `channel` on the `interaction` point                                                           | plan decision 13; models Meters                                                                                 |
| 12  | RPC names as built; wire `Message` fixtures carry `answering`                                                          | models "Home RPCs", "Wire"                                                                                      |

The scan fixes' own consequences (the chat locale read, the arrival watermark, empty inbox pages,
capped counts, migration 10, and the scan guard's inventory) are rows 13–17 of the plan's
reconciliation table. New row cost of all of it: none.

Checked and consistent: the agent page makes seven home calls today (`profile`, then `messages`,
`inbox`, `hooks`, `addresses`, `trail`, `approvals`), as stage 8 plan item 8 says. Replies to mail
and webhooks have `locale = 'chat:owner'` and `channel = 'chat'`, so stage 8's `latest` read through
`item_locale_idx` includes them, as its plan says. Stage 7 added no index and no `seq` for arrival
roots, so the feed cursor (`m<seq>`) is unchanged.

## Known issues and gotchas

- **Lint at hand-off.** `bun run lint` passed on stage 7's files. At the end of the session it failed
  only on another agent's in-progress files: Prettier on `features/agents/recall/docs/*.md` and
  `src/lib/spikes/recall/*`, ESLint on `src/lib/spikes/recall/recall-spike.worker.js` (an unused
  `n`), and `architecture:check` on `node:fs`/`node:url` in `src/lib/spikes/recall/recall.test.ts`
  and `src/lib/composition/scan-guard.test.ts`. Not touched here.
- **E2E flakes seen (five full runs, 62 tests each).** Run 1 failed three tests that were stage 7
  contract changes, fixed in the tests (rotation 410, the unsigned probe, `answering: null`). Run 2:
  `agents.e2e.ts` "birth five agents" got `socket hang up` from wrangler dev on a `POST /api/agents`;
  runs 3–5 passed 62/62. Before the full runs, "a member removed after mailing" timed out once (45 s)
  waiting for the refusal reply in a two-file run; it passed alone and in all five full runs. Neither
  reproduced; if either recurs, capture the preview log first.
- **Local mail needs a domain.** `preview:e2e` now passes `--var AGENT_EMAIL_DOMAIN:agents.test`.
  The local endpoint is `POST /cdn-cgi/handler/email?from=…&to=…` (wrangler 4.110), not
  `/cdn-cgi/local/email`. It answers 200 whatever the app decides.
- **The fake model reads under a header.** Mail and webhook roots wrap the instruction
  (`From: …`, `Webhook "…"`); the scripted planner now looks through paragraphs and lines. A
  streaming fake (stage 8's `paceMs`) must keep that.
- **The authserv-id is confirmed** (`mx.cloudflare.net`, read from the one stored production mail).
- **Not deleted:** `src/lib/modules/agents/adapters/webhooks/hook-verifier.ts` and its test are
  unused; deleting files needs Sam's OK.
- **Not measured:** a mail copied to another person and a 50 KB mail on preview, and cold-start
  arrival recovery reads (the replay covers the copied mail: 27 home).
- **Tooling:** stopping the preview's background task can leave `workerd.exe` on port 4173, and a
  second `preview:e2e` started while one runs can half-delete `.svelte-kit-output` (the running
  server then serves a page that never hydrates). Stop every wrangler and workerd for this repo
  before restarting. The Playwright MCP browser keeps its profile: sign out before a fresh check.

## Deploy prerequisites (unchanged by stage 7)

The Queue `address-turns`, the Analytics Engine dataset `address_meters`, and D1 `0013`–`0014`
remotely. Stage 7 adds home migration 9, which runs on each home's next wake. Each needs Sam's OK.
