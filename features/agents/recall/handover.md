# Agents — handover to recall (R1, then R2)

Recall already has its four documents under [`docs/`](docs/plan.md). They were written on
2026-12-12, before stage 8 was built, against stage 8 **as designed**. This handover says what
stage 8 actually built, and lists each place where the recall documents assume something different.

## Where stage 8 left things

- **Built 2026-12-13, not committed.** Stages 4–9 are on `feature/agents-and-places`; the last
  commit is `177a720` (the stage 8 documents reconciled with stages 7 and 9). Stage 8's code, tests,
  and document updates are in the working tree. Nothing is deployed.
- **What exists.** `GET /api/agents/<id>/live` is a hibernating WebSocket on the agent's home. It
  only receives (a client may send the literal `ping`). The home pushes `ready`, `message`,
  `token`, `approval`, and `closing` frames. The agent's page opens it and stops polling; polling
  is the fallback while no socket is open. Shapes and rules are in
  [`stage8/docs/models.md`](../stage8/docs/models.md), with two "As built" sections (the home; the
  edges), and the client contract is in `docs/neon/expo-client.md` ("Live").
- **The parts recall will meet:**
  - **Publish after commit.** A home write publishes each chat row it gave a new feed `seq`, and
    each approval it created or changed. Everything else publishes nothing. `AgentStore` stages the
    values inside its transaction wrapper; every `AgentHome` entry point ends with `publish()`.
  - **Streaming.** `chat.converse` declares `streams: 'text'`. `think({ onText })` hands each delta
    up with its attempt number. The turns consumer makes a `LiveRelay` only when
    `turnContext.live` is true, extracts the reply's `say` with `sayStream()`, and calls
    `AgentHome.stream` at most once per 250 ms and 16 times a turn. `stream` runs no SQL.
  - **`TurnContext` gained three fields:** `live`, `answering` (null for chat, else the mail's
    subject or the hook's `givenTo`), and `message.receivedAt`. All come from rows already read,
    or from memory.
  - **One first read.** `AgentHome.opening` answers the profile, the latest 50 messages with the
    feed's head, pending approvals, the inbox's newest page, addresses, hooks, and the trail in one
    call. The agent page's load makes that call and nothing else.
  - **History and cursors.** `GET …/messages/latest?before=` reads the newest messages by arrival.
    Chat cursors are tagged with the agent (`m<seq>.<tag>`, `h<n>.<tag>`), and one the conversation
    never gave out is `400 invalid_cursor` (`4400` on the socket).
  - **Membership.** The upgrade reads the member row from D1. Each socket has a 15-minute lease.
    Removing a member closes their sockets on the organisation's agents (`4403`) and clears the
    organisation from their sessions (below).
- **Measured** (replay and preview agree; details in
  [`stage8/docs/plan.md`](../stage8/docs/plan.md), "Measurements"):
  - A watched, streamed turn writes what an unwatched one does: plain 24 + 7 = 31, forum
    33 + 7 = 40, a public forum that waits 32 + 7 = 39, owner mail 31 and 40, webhook 28, 37, and 36
    refused out of scope. The upgrade, `stream`, `publish`, `opening`, `latest`, and `dropViewer`
    write no row.
  - 2–4 `stream` calls per watched turn with the fake model at 40 ms a word.
  - Send to first token about 1.0 s on preview (`firstTokenMs` 1,009–1,035), nearly all of it the
    local Queue's wait. The whole consumer of an unwatched turn takes 4 ms at p50.
  - An idle open chat made 0 HTTP requests in 10 minutes (stage 7: 120).
  - Rows read, the same at 1k and 100k items (mixed / mission / mailbox): `opening` 158 / 136 / 91,
    `latest` 52 / 52 / 7, an older page 53 / 53 / 6, strict `messages` 52 / 52 / 6, catch-up 5, far
    behind 52 / 52 / 6.
- **Checks.** 1,403 unit tests (110 files; also green with `SCAN_GUARD=full`), `bun run check` 0
  errors, `bun run lint` clean, 72 E2E tests (five full runs on preview, no failure and no flake:
  three at 71 before the webhook journey was added, two at 72).

## What stage 8 built that the recall documents assumed differently

Each row names the recall text, what stage 8 built, and what recall must do.

| #   | Recall says                                                                                                                                               | Stage 8 built                                                                                                                                                                                                                                                                 | What to change in recall                                                                                                                                                                                                                         |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | "Stage 7 owns migration 9 and stage 8 may add one, so this stage's number is fixed when it merges" (`models.md`, "Home migration R").                     | Stage 8 added **no** migration. The home is at **10** (the scan fixes, commit `9ebd55f`).                                                                                                                                                                                     | Migration R is **11**. `home-migration.test.ts` starts from a home at 10.                                                                                                                                                                        |
| 2   | "Stage 8 rewrites how a turn calls the model (streaming through `integrations`); R2 rewrites the same path into a loop" (`plan.md`, "Where it slots in"). | The rewrite is small: `turns.ts` passes `onText` to one `think()` call, only when `context.live`, and awaits `relay.close()` before `settle` or `propose`. The relay is per **turn**: its 16-call budget and the frame's `attempt` belong to the turn root, not to a thought. | R2's loop makes one relay per turn and passes it to each step, numbering attempts across steps (a higher attempt replaces the preview; no wire change). Decide which steps stream: a step that only calls a recall tool has no reply to preview. |
| 3   | R2's tools are answered inside the turn; the documents say nothing about what the viewer sees meanwhile.                                                  | `sayStream()` previews only the top-level `say` string of the model's JSON answer (or plain text). A step whose answer has no `say` previews nothing. The client drops a preview when the reply for that `causeId` arrives.                                                   | Say in R2's behavioural document what a watcher sees during a tool loop: nothing until the final step's `say`, or a `say` per step (each a new attempt, which replaces the last).                                                                |
| 4   | The `extract` task is a new task kind through `think()` (`plan.md`, decision 6).                                                                          | Streaming is opt-in per call: no `onText`, no `stream: true` to the provider, and the fake model paces only a call that listens.                                                                                                                                              | The extraction consumer passes no `onText`. It then costs nothing more and is not slowed by `REHEARSAL_STREAM_MS` in E2E.                                                                                                                        |
| 5   | An action records `cites`, and "the item view of the challenge shows its `cites` edge" (`E2E.md`); `ApprovalView` is not mentioned.                       | An approval is now **pushed** as an `approval` frame carrying the whole `ApprovalView` (which includes its action) to every member watching, and `toApprovalView` is shared by the list and the frame.                                                                        | If `cites` joins the action inside `ApprovalView`, it goes out on the frame too. Clients ignore unknown fields. Check it holds nothing a plain member may not read, and update the frame fixtures that match an `ApprovalView` exactly.          |
| 6   | R1 adds home writes: `recordExtraction`, read pointers, claims, `cites` in an item's `meta`.                                                              | The publish rule is by row: only a chat row given a new `seq`, or an approval created or changed, is pushed.                                                                                                                                                                  | None of R1's writes may give a chat row a new `seq`, or they will be pushed as `message` frames. Writing `meta` on an action's item must not bump its `seq`. Add R1's writes to `agent-store.test.ts`'s "publishes nothing" cases.               |
| 7   | "Recall joins the guard" (`plan.md`, scan budget).                                                                                                        | The guard gained six stage 8 operations (`latest` twice, strict `messages`, `opening`, catch-up twice) in three histories.                                                                                                                                                    | No conflict. If recall adds anything to the agent page's first read, it goes inside `opening` (ADR 0003's note: sections that read one object are read in one call) and `opening`'s guard number moves; otherwise it is the section's own route. |
| 8   | `rows-per-turn.test.ts` additions for recall rows, "turn rows unchanged (31 and 40)".                                                                     | The file has a stage 8 block and two new parts of `Meter`: `publish` (runs after every home phase when set) and `ran()` (statements a phase ran, reads included).                                                                                                             | Use them: recall's cases can assert that a turn with extraction still publishes the same frames, and that recall's reads write 0 rows.                                                                                                           |
| 9   | "A test polls for the reply or for `extracted_through`" (`E2E.md`).                                                                                       | The page no longer polls while its socket is open; the API still answers polls. `agent-live.e2e.ts` has helpers for reading frames (`watchLive`), for sockets opened by hand, and for recording previews.                                                                     | Polling the API in a test still works. A test that watches the page for a reply needs nothing new. A watched turn in E2E takes about half a second longer (the paced fake model).                                                                |
| 10  | The recall turn reads `TurnContext` as stage 7 built it.                                                                                                  | `TurnContext` also has `live`, `answering`, and `message.receivedAt`; `AgentStore.turnContext` answers `StoredTurnContext` (without `live`), and `AgentHome.turnContext` adds it.                                                                                             | Fixtures of a `TurnContext` need the three fields.                                                                                                                                                                                               |

Checked and consistent: stage 8 reads no forum, so it records no read pointer; its relay is per
turn, as recall's plan asked; `firstTokenMs` and `liveCalls` sit beside `channel` on the
`interaction` point, and recall's own meter stream does not collide with the new `live` stream.

## Known issues and gotchas

- **The socket does not open under `bun run dev`.** Vite's dev server never hands a WebSocket
  upgrade to the app (which runs in Node there), so the handshake is never answered: the page stays
  `connecting`, shows neither "Live" nor "Reconnecting…", and polls as in stage 7. `preview` and
  `preview:e2e` hold the socket. Fixing dev needs the upgrade proxied to a Worker that can run
  `upgradeLive`: a change under `workers/**` or to how dev runs the app, which needs Sam's OK. Seen
  once: Vite exited with an unhandled `read ECONNRESET` when a browser holding such a pending
  handshake was killed.
- **A removed member, fixed in stage 8, with a delay of up to 60 seconds.** When an admin removes
  someone, their sockets close at once (`4403`) and cannot reopen, and `afterRemoveMember` clears
  the organisation from each of their sessions that had it active. Plain HTTP follows once their
  browser's session cookie cache lapses (`cookieCache.maxAge: 60`): then the agents API answers
  `403 no_organisation`, they are still signed in, and the app gives them an organisation of their
  own on their next page (the agent's page answers 404 there). Inside the 60 seconds a reload still
  renders the conversation from the cached session, while the page says they are no longer a
  member. Proven in `agent-live.e2e.ts` (the cache cookie deleted) and in the browser (the cookie
  left to lapse).
- **Someone who leaves by themselves** (`/organization/leave`) runs no hook in Better Auth 1.6.23:
  their sockets stay until the lease ends (15 minutes at most), then are refused `4403`.
- **Five pages still answer 500 to a session with no organisation.** `agents`, `places`,
  `integrations`, `diagnostics`, and `settings/thinking` read the session before the layout has
  given it an organisation, and answer "No active organisation for this session." on that
  session's first request to them; the second request works. The agent page had the same line and
  was fixed in stage 8 (it waits for the layout only in that case). Not changed: outside the stage.
- **No real model has streamed.** The OpenRouter SSE fixture is hand-built, not recorded, and no
  streamed call was made (there is no key). The first owner key will be the first real stream:
  watch `liveCalls` and `firstTokenMs` on the `interaction` stream.
- **Previews are prefixes.** The relay has no timer, so the words of a reply's last quarter second
  are never a `token` frame; the settled reply carries them. A test asserts a prefix. A preview
  lives for about half a second, so `agent-live.e2e.ts` records it with a `MutationObserver`.
- **An idle socket outlives its lease, by design.** It is sent nothing; the first frame due to it
  becomes `closing { lease_ended }` (`4001`) and the client reconnects at once (measured: a new
  socket `ready` 18 ms later, the message delivered as catch-up).
- **Client deviations** (models.md, "As built: the edges"): `4002` does not reconnect (the tab
  keeps polling); an empty `?after=` is a 400; a decided approval leaves the list and a status line
  says what was decided.
- **The local Queue adds about a second** to every turn on preview (Miniflare's batch wait). It is
  the whole of the measured first-token time, and says nothing about production.
- **Tooling:** stopping the preview's background task can leave `workerd.exe` on port 4173, and a
  second `preview:e2e` started while one runs can half-delete `.svelte-kit-output`. Stop every
  wrangler and workerd for this repo before restarting. Each forced stop leaves an empty
  `miniflare-*` folder in the temp directory. The Playwright MCP browser keeps its profile: sign
  out before a fresh check. Under `bun run dev`, Vite reloads the page once after its first
  dependency optimisation, which loses a half-typed sign-in.
- **E2E flakes:** none in five full runs. Stage 7's two (a `socket hang up` on `POST /api/agents`;
  "a member removed after mailing" timing out once) did not recur.

## Open decisions for Sam

1. **The socket in dev** (above): accept polling in dev, or allow the change that proxies the
   upgrade. Recommendation: accept polling in dev for now, since `preview` is where live chat is
   exercised, and look again at stage 10, which reworks the runtime Worker anyway (the split alone
   does not fix it: under Vite the route still runs in Node).
2. **The five pages that answer 500** to a session with no organisation: give them the agent
   page's one-line fix, or resolve the organisation once in `hooks.server.ts`. Recommendation: the
   one-line fix, with the removed-member journey as its test.
3. **Deploy and watch.** The `live` stream's `resumeCode` after the first production deploy is
   stage 10's trigger ("deploys drop live sessions"); `firstTokenMs` there decides the ledger fold
   (`NEXT.md`, decisions).

## Deploy prerequisites (unchanged by stage 8)

The Queue `address-turns`, the Analytics Engine dataset `address_meters`, and D1 `0013`–`0014`
remotely. Home migrations 9 (stage 7) and 10 (the scan fixes) run on each home's next wake. Stage 8
adds no binding, secret, Queue, class, migration, or `code_update_strategy`; `REHEARSAL_STREAM_MS`
is a test variable in `preview:e2e` only. The account has no AI Gateway, so model calls stream
straight from OpenRouter. Recall's R1 adds the Queue `address-extract` and home migration 11. Each
needs Sam's OK.
