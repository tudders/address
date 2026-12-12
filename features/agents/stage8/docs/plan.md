# Agents — stage 8 plan

| Field     | Value                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Feature   | `agents`, with `thinking`, `integrations`, `auth` (one membership hook), and composition (the consumer, the meters)                                                                                                                                                                                                                                                                                                                                  |
| Stage     | `stage8`: live chat                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Owner     | `agents` for the home's sockets, frames, history read, and cursors; `integrations` for streaming operations; `thinking` for streaming a thought; composition for the relay from the consumer to the home, the upgrade route, and the meters                                                                                                                                                                                                          |
| Type      | A push channel and a bounded history read on top of the stage 7 turn. No new table, no new index, no binding, no secret, no migration                                                                                                                                                                                                                                                                                                                |
| Builds on | Stage 7 as designed in [`stage7/docs/`](../../stage7/docs/plan.md) (turn roots for mail and webhooks, `Message.answering`, issued hooks, `MeterChannel`), on stage 9's schema (home migration 8, ledger migration 5)                                                                                                                                                                                                                                 |
| Decisions | [ADR 0002](../../../../docs/architecture/decisions/0002-ssr-with-client-hydration.md) (no reload), [ADR 0003](../../../../docs/architecture/decisions/0003-sections-own-their-data.md) (sections; amended for the agent page here), [ADR 0005](../../../../docs/architecture/decisions/0005-prompt-injection-defence.md) (only validated output settles)                                                                                             |
| Reviews   | [Scale review](../../../../docs/architecture/review-2026-12-09-scale-and-expansion.md) findings 8 and 11; [Neon](../../../../docs/architecture/review-2026-12-10-neon-feedback.md) §2.1 (the executor blocks streaming), §4.2 items 1, 2, and 4, bug 6 (six home calls per page), bug 9 (chat replays from `seq = 0`), §6.3 (the stage 10 and ledger-fold triggers); [`scale.md`](../../../../docs/architecture/scale.md) rules 3, 9, 10, 12, 13, 15 |
| Contract  | [`docs/neon/questions.md`](../../../../docs/neon/questions.md) Q4 (frames and close codes), [`docs/neon/expo-client.md`](../../../../docs/neon/expo-client.md) "Chat"                                                                                                                                                                                                                                                                                |
| Trigger   | Sam's row budget: 31 rows per plain turn and 40 per action, home plus ledger. Live chat adds **no row** to any turn, and streaming writes none (see "Rows and cost")                                                                                                                                                                                                                                                                                 |

## Outcome

Sam opens Scout's page. One home call paints the shell, the latest 50 messages, the pending
approvals, and the other sections. The page opens a WebSocket to Scout's home and stops polling. Sam
asks "What can you do?". His message appears as `delivered`, then `thinking`, pushed. Scout's reply
appears word by word as the model writes it, and is replaced by the stored reply the moment it
settles. A forum turn that needs an admin pushes its approval card to every member watching. Sam
scrolls up and the older messages load 50 at a time. A cursor the server never gave out is a
`400 invalid_cursor`, never a silent replay of the whole conversation.

The turn writes the same rows it wrote in stage 7: 31 for a plain reply, 40 for an action. Tokens,
frames, the socket, and the history read write none. When the socket cannot be held, the page polls
as it does today.

## Scope

| #   | Item                 | Module                      | What                                                                                                                                                                                                                                                                                |
| --- | -------------------- | --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | The live socket      | `agents`, routes            | `GET /api/agents/<id>/live`: a WebSocket accepted by the agent's home with the Hibernation API (`ctx.acceptWebSocket`). Receive-only. Frames: `ready`, `message`, `token`, `approval`, `closing` (Q4, amended in models.md).                                                        |
| 2   | Publish after commit | `agents`                    | Every home write that changes the chat feed or an approval (`post`, `markThinking`, `settle`, `propose`, `complete`, `resolveApproval`) queues the changed values in memory. After the transaction commits, the home sends them to its sockets. No row, no alarm, no extra call.    |
| 3   | Streaming operations | `integrations`              | An operation may declare one string output field that streams. The executor hands provisional deltas to the caller, then validates the **whole** output against the schema, as today, and checks it equals what was streamed. `chat.converse` streams `text` over OpenRouter's SSE. |
| 4   | Streaming a thought  | `thinking`                  | `think()` passes `onText(delta, attempt)` down to the gateway. A fallback to the next model starts a new attempt. The OpenRouter gateway streams through the executor. The fake gateway can pace its words for tests.                                                               |
| 5   | The relay            | composition, `agents`       | The consumer extracts the reply text (`say`) from the streaming JSON answer, batches it, and forwards it to the home with `AgentHome.stream`, which writes no row. At most one call per 250 ms and **16 per turn**, and none when nobody is watching.                               |
| 6   | History: latest N    | `agents`, routes            | `GET /api/agents/<id>/messages/latest?before=<older>&limit=`: the newest messages by arrival, a page at a time, read from `item_locale_idx`, with `head`, the feed cursor to continue from live.                                                                                    |
| 7   | Cursors that refuse  | `agents`, routes            | Feed (`after`) and history (`before`) cursors carry a tag from the agent's id. Unreadable, another agent's, or ahead of the feed: `400 invalid_cursor` on HTTP, close `4400` on the socket. No `after` still means "from the start".                                                |
| 8   | One first read       | `agents`, routes, UI        | `AgentHome.opening` answers the profile, the latest page, pending approvals, the inbox page, addresses, hooks (admins), and the trail in one call. The page makes one home call plus the upgrade (stage 7's page makes seven).                                                      |
| 9   | Socket auth          | routes, `auth`, composition | At upgrade: the session, then the member row read from D1 (not the cookie-cached role), then the home's own ownership check. Each socket carries a 15-minute lease. Removing a member closes their sockets on the organisation's agents at once.                                    |
| 10  | Polling as fallback  | UI                          | The chat polls (1 s while a reply is owed, 5 s otherwise) only while it has no open socket, and reconnects with backoff. A dropped socket catches up from its last cursor.                                                                                                          |
| 11  | Meters               | composition                 | `interaction` gains `liveCalls` and `firstTokenMs`. A new `live` stream: one point per socket opened or refused, with the close code that ended the client's previous socket, which is stage 10's trigger.                                                                          |

## Decisions

Taken while writing these documents, each with a recommendation, as stage 6 did. Open to Sam before
code starts; anything that changes a shipped contract is also under "Needs Sam's OK".

1. **Tokens reach the home through a no-row RPC from the consumer.** The model call stays in the
   Queue consumer (`scale.md` rule 12), so tokens must travel from there to the home that holds the
   sockets. Recommendation: the consumer calls `AgentHome.stream({ causeId, attempt, seq, text })`
   with batched text. The home runs no SQL and sends a `token` frame to each socket. Bounds, all in
   `liveRules`:
   - At most one call in flight, and a new one no sooner than **250 ms** after the last.
   - At most **16 calls per turn**, across fallback attempts. After that the preview stops and the
     settled message carries the rest.
   - **None when nobody watches.** `turnContext` reports `live` (the home has an open socket, read in
     memory). `stream` answers `{ watching }`, and the relay stops when it reaches 0. A turn no one
     is watching, which includes most mail- and webhook-started turns, costs nothing extra.

   Cost: each call is one Durable Object request at $0.15 per million, so at most **2.4 µUSD per
   turn**, against about 42 µUSD for the turn itself. Between calls the home holds only hibernatable
   sockets and no timer, so it is idle and eligible for hibernation, and that time is not billed as
   duration ([pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/):
   "Durable Objects that are idle and eligible for hibernation are not billed for duration").
   Outgoing WebSocket messages are free (same page, footnote 2).

   Rejected:
   - **One RPC session per turn** (`stream()` returning an `RpcTarget`, whose calls are not billed as
     separate requests, per the same pricing page). It would cost one request instead of up to 16.
     But the open session holds the home in memory for the whole model call, which is billed duration:
     about 5 s × 128 MB ≈ 0.6 GB-s ≈ 8 µUSD, more than the 2.4 µUSD it saves. It also adds a session
     lifetime to manage across a consumer crash.
   - **The consumer opening a WebSocket to the home.** An outgoing socket cannot hibernate and "prevents
     eviction for up to 15 minutes" ([WebSockets](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)).
   - **A Queue per chunk.** It adds seconds of latency, and three operations per chunk.

2. **The executor keeps validating whole outputs; streamed text is provisional.** Recommendation:
   - An operation opts in by declaring `streams: 'text'`, naming one string field of its output. The
     executor passes `onPartial` to the handler only for such an operation, and only when the caller
     gave one. A dynamic caller cannot get partial data from an operation that never declared it.
   - The handler calls `onPartial(delta)` as text arrives. Then it returns the whole output, and the
     executor validates it against the operation's schema, exactly as today.
   - **A whole output that disagrees with what was streamed is a failure.** The executor joins the
     deltas it passed on and compares them with `output[field]`. A mismatch is
     `provider-error` "The stream did not match the result."
   - Any failure after partials, whether validation, a mid-stream error, or a mismatch, means the
     caller must discard them. `thinking` does: the next model is a new `attempt`, and a refusal
     settles the message with no reply.
   - **Only validated output is ever stored.** The agents module parses the whole answer
     (`parseAnswer`) and settles it, as in stage 6. A token is never parsed, stored, or acted on.

   This answers Neon §2.1 without weakening the executor's one promise ("validates the output,
   returns a normalised result").

3. **What streams is the reply's words, not the model's JSON.** A `plan` turn answers one JSON
   object, `{ "say": …, "actions": […] }` (`turnInstructions`). Streaming it raw would show the
   owner braces and tool calls. Recommendation: `sayStream()` in the agents domain, a small
   incremental JSON lexer that tracks depth and string state, emits only the decoded characters of
   the top-level `say` string, and passes text through unchanged when the answer does not start with
   `{` (`parseAnswer`'s plain-reply case). It is capped at `parseAnswer`'s length. Then:
   - Tokens are a preview. The settled reply replaces it, because it is what was validated.
   - An action turn's settled reply ("Created the forum …") differs from its streamed `say`
     ("Creating the forum …"). The replacement shows that.
   - If the AI Gateway in front of OpenRouter has Guardrails on, the gateway buffers the whole
     response and returns it unstreamed ([Guardrails, streaming behaviour](https://developers.cloudflare.com/ai-gateway/features/guardrails/usage-considerations/)).
     The preview then arrives as one piece. That is correct, only less live (Needs Sam's OK, item 4).
4. **Token frames are keyed by the message being answered.** Q4 keyed `token` frames by the reply's
   `messageId`. The reply has no id until it settles: `insertReply` makes one inside `settle` or
   `complete`. Recommendation: `{ type: 'token', causeId, attempt, seq, text }`, where `causeId` is
   the turn root's id: the member's chat message, or, after stage 7, the mail or delivery being
   answered. Every reply already carries that id as `causeId`. A client:
   - keeps one preview per `causeId`;
   - replaces it when a higher `attempt` starts;
   - drops it when a `message` frame brings the agent's reply with that `causeId`, or the root
     settles `refused` or `failed`.

   This is a contract change from Q4 (Needs Sam's OK, item 2).

5. **Settled messages and approvals are pushed from the home's own writes.** Recommendation: publish
   after commit. The store queues each message whose feed position moved, and each approval created
   or resolved, in memory, and appends to that queue only after the transaction returns. Every
   `AgentHome` entry point (RPC or alarm) ends with `publish()`, which sends the queue to the
   sockets and empties it. This covers:
   - the member's `post`;
   - the alarm's `markThinking`;
   - the consumer's `settle`, `propose` (an approval), and `complete`;
   - an admin's `resolveApproval`.

   The home is single-threaded and each write is synchronous, so frames leave in feed order. A frame
   lost to a crash between commit and send is recovered by the client's catch-up from its last
   cursor, because every `message` frame carries its cursor.

6. **Auth on the socket.** Recommendation:
   - **At upgrade, in the route:**
     - the session (`hooks.server.ts`, as every `/api` call);
     - the active organisation;
     - **the member row, read through the request's D1 session, not the cookie-cached role.** The cookie
       cache can say "member" for minutes after a removal, and a socket lives for much longer than a
       request. It is one indexed row per upgrade, and a viewer upgrades at most about four times an
       hour.
   - **In the home:** its ownership check (`refusal(organizationId)`), as every owner call.
   - **Refusals** are a socket that is accepted and closed at once, with Q4's codes, so a browser can
     tell why:
     - `4401`: no session. Sign in, and do not reconnect.
     - `4403`: not a member.
     - `4404`: no such agent here.
     - `4400`: bad cursor.
   - **Each socket carries a lease** in its attachment (`serializeAttachment`): the viewer, the
     organisation, and an expiry 15 minutes ahead (or the session's own expiry, if sooner).
     `publish` and `stream` check it before sending. A socket past its lease is closed `4001`
     (`lease_ended`) instead of being sent to, and the client reconnects at once, which re-runs every
     upgrade check. An idle socket past its lease is sent nothing, so nothing leaks.
   - **Losing membership mid-connection closes the socket at once.** Better Auth's
     `afterRemoveMember` hook (where stage 5 already refreshes member addresses) calls a composition
     function, `closeLiveViewer(env, organizationId, userId)`. It reads the organisation's agents (one
     directory page, five at most) and calls `AgentHome.dropViewer(userId)` on each. The home
     closes that viewer's sockets with `4403` (`not_a_member`), found by their tag, in memory, with
     no row. This is the fan-out `scale.md`'s ceilings already accept for `rekeyAgents` (rule 3,
     bounded by the five-agent cap, on a rare admin action), and it is the "membership changes
     push a revocation to each agent's home" exit the authority ceiling names. Record it in that
     table. The lease is the backstop for a revoked or expired session and for a failed push.
   - **A role change needs nothing.** Every member may read the chat and the approvals. Nothing an
     admin alone may see (a hook's secret) is ever framed.
7. **The history read uses an index the home already has.** Recommendation:
   `GET /api/agents/<id>/messages/latest?before=<older>&limit=` reads chat items newest first by
   arrival (`n`), through `item_locale_idx (locale, n)`, with `locale = 'chat:owner'`. Every chat
   item has that locale, including stage 7's replies to mail. It returns
   `{ items, older, head }`:
   - `items` are oldest first, ready to render.
   - `older` is the `before` cursor for the page above, or null at the start.
   - `head` is the change-feed cursor at the moment of the read, so a client continues with the
     socket or `?after=head` and misses nothing.

   All three are read in one synchronous call, so they agree. It reads `limit + 1` rows and writes
   none. No new index. Limit 50 by default, 100 at most.

8. **Cursors refuse instead of replaying.** Today an unreadable `after` reads as "from the start"
   (`decode` in `inbox-schema.ts`), so a tampered or foreign cursor silently replays every message
   (Neon §4.2 item 4). Recommendation:
   - Every chat cursor becomes `m<seq>.<tag>` (feed) or `h<n>.<tag>` (history). The tag is the
     last 8 characters of the agent's id: it is not a secret, only proof the cursor came from this
     agent.
   - The following are all `400 invalid_cursor` "That cursor did not come from this conversation.
     Start again from the latest messages.":
     - a cursor that does not decode, has the wrong kind, or has another agent's tag;
     - a feed cursor ahead of the feed's head (another home's, or a home that lost its history);
     - a history cursor past the newest item.
   - An untagged `m<seq>` issued before stage 8 is still accepted while `seq` is not ahead of the
     head, so a client holding one is not broken by the deploy.
   - **No `after` still means "from the start".** It is explicit, documented, and what an empty
     client needs. The web page no longer uses it.

   The inbox's `i<n>` and the keyset cursors (`trail`, `addresses`, `approvals`) keep their lenient
   reading in this stage. They page forward from a first page the client was given, so a bad one
   costs a restart of that list, not a replay of the conversation (Out of scope).

9. **The agent page's first read is one home call.** Stage 7's page makes seven: `profile` (awaited
   as the ownership check), `messages`, `inbox`, `hooks`, `addresses`, `trail`, and `approvals`, all
   to the same single-threaded home (Neon bug 6). Recommendation: one awaited
   `AgentHome.opening(organizationId, { canManage })`. It runs every read in one Durable Object
   event, a few milliseconds of SQL, and answers each section's slice. The page load then returns
   each slice as its own resolved promise, so the section components and their `{#await}` blocks
   do not change.
   - **Why not two calls?** The shell already waited for one round trip (`profile`). A second call
     to the same object only queues behind the first. One call paints every section as soon as the
     shell, which is what ADR 0003 asks for.
   - **ADR 0003 gains a note:** sections that read one single-threaded object are read in one call.
   - The socket's upgrade is the page's only other home call. The thinking page is unchanged.
10. **Polling stays, as the fallback only.** Recommendation:
    - The chat polls exactly as today (1 s while a member's message is `delivered` or `thinking`,
      5 s otherwise, only while the tab is visible), and **only while it holds no open socket**.
    - It reconnects with backoff: 1, 2, 4, 8, 16, then every 30 s, with jitter. A lease end (`4001`)
      reconnects at once.
    - `4401` stops both, and asks the viewer to sign in. `4403` and `4404` stop both, and say why.
    - Each reconnect sends `after=<the last cursor it holds>`, so it misses nothing.
    - The Expo client can do the same (`expo-client.md`).
11. **The socket is receive-only, and pings cost nothing.** Messages are sent with
    `POST /messages`, so every send keeps its receipt and `clientId` (Q4). Recommendation:
    - Any client frame except the literal `ping` closes the socket `4400` (`receive_only`).
    - The home sets `setWebSocketAutoResponse('ping' → 'pong')`, which the runtime answers without
      waking the object ([WebSockets](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)).
    - The web client sends no ping by default. If the manual check finds an idle socket closed by
      the network, the client pings every 50 s, at no cost to the home.
12. **Deploys today: rely on deferred code updates, and keep the home hibernation-eligible.** Until
    stage 10, `AgentHome` ships in the app's Worker (`worker.js`), so every deploy is a code update for
    every home. Since 2026-10-30, Durable Objects defer code updates by default:
    - An active object keeps its old code for up to 300 s while it waits to hibernate.
    - Hibernation API sockets "remain connected when an object adopts new code after hibernating".
    - An object still active at 300 s is reset, "losing in-memory state and disconnecting
      WebSockets" ([code updates](https://developers.cloudflare.com/durable-objects/deployments/durable-objects-code-updates/);
      [architecture guidance](https://developers.cloudflare.com/durable-objects/best-practices/architecture-guidance/)).

    So stage 8's sockets survive most deploys, provided the home can hibernate.
    Recommendation:
    - **No `setTimeout` or `setInterval` in the home, ever.** Docs: they prevent hibernation.
    - **No RPC sessions held open** (decision 1). No outgoing sockets.
    - **Nothing in memory that a reset would lose for good.** The watermark, the post rows, and the
      turn claims are already rebuilt or tolerated (stage 9). A socket's state lives in its
      attachment.
    - **No `code_update_strategy` change** (it would be a deploy-config change). The default's 300 s
      is ample for turns that take seconds.
    - **Measure what still drops.** On each upgrade the client reports the close code that ended
      its previous socket and how long it was disconnected (`?resume=<code>&gap=<ms>`, decision 13).
      Abnormal closes (1006, 1001, 1012) bunched in the minutes after a deploy are stage 10's
      trigger, "deploys drop live sessions".

13. **Meters.** Recommendation:
    - `interaction` gains `liveCalls` (the `stream` calls this turn made) and `firstTokenMs` (from
      the message's `receivedAt` to the first `stream` call, or null). The Durable Object request
      count in `estimatePlatformCost` includes `liveCalls`.
    - A new `live` stream (`composition/meters.ts`) gets one point per upgrade, written by the route,
      not the home. Its fields are `outcome`, `resumeCode`, `gapMs`, and `catchUp` (frames sent at
      connect):
      - `outcome` is `opened`, `refused_session`, `refused_member`, `refused_agent`, or
        `refused_cursor`;
      - `resumeCode` is the client's last close code, or null.
    - Opaque ids and enums only, as every meter.
14. **The E2E fake model streams at a pace.** The fake gateway calls `onText` word by word with no
    delay, so a test would see one token frame. Recommendation: `createFakeGateway({ paceMs })`. The
    rehearsal gateway reads `REHEARSAL_STREAM_MS` (outside production only, default 0), and
    `preview:e2e` passes `--var REHEARSAL_STREAM_MS:40`. That is a `package.json` script, not a
    deploy config. A twenty-word rehearsal reply then streams over about 0.8 s, in three or four
    frames.
15. **The `thinking` status is still written.** Stage 9 listed "stop writing `thinking` once stage 8
    pushes it live" as a way below the row floor that needs Sam's OK. It is not taken: the mark is
    stage 9's durable "handed on" record, and polling clients and the Expo app read it. The pushed
    `message` frame carries it at no extra cost.
16. **The ledger fold is still decided by numbers.** `NEXT.md` asked to revisit folding
    `ThinkingLedger` into `AgentHome` at stage 8's latency numbers. Stage 8 measures send-to-first-token
    and splits it: Queue wait, `turnContext`, settings and `reserve` (the ledger, cold or warm), model
    time to first byte. Recommendation: fold only if a cold ledger adds more than 250 ms to p95 first
    token (Neon §6.3's line for cross-region RTT). Otherwise keep two objects.
17. **Limits.** Recommendation: 100 sockets per home and 5 per viewer, as `liveRules`. A viewer's
    sixth socket closes their oldest (`4002`, `replaced`). A home's 101st connection is refused
    (`4429`, `too_many`). Frames are JSON text, and a `token` frame's `text` is at most 2,048
    characters. The runtime's limit is 32,768 sockets per object ([State API](https://developers.cloudflare.com/durable-objects/api/state/)).

## Where the code differs from the brief and the contracts

- **The fake and OpenRouter gateways already have `onText`.** `ModelRequest.onText` and
  `ThinkInput.onText` exist. The OpenRouter gateway calls it once with the whole text ("Not streamed:
  the integrations executor validates a whole output. One piece, whole."). The consumer passes none.
  Stage 8 adds the attempt number, the executor path, and a caller.
- **`think()` retries on the next model inside one call.** A preview from a failed first model must
  be discarded. Hence `attempt` on every token (decision 4).
- **The model's answer is JSON.** See decision 3. Q4's contract assumed plain text.
- **Q4's `token.messageId` cannot exist yet.** See decision 4.
- **`AgentHome` has no `fetch`.** Every call so far is RPC. The upgrade needs `fetch(request)`,
  because a `101` with a `webSocket` is a `Response`. It is the class's only `fetch` path, and it
  takes nothing but upgrades from the app's route.
- **SvelteKit writes headers onto an endpoint's response** (`respond.js` sets headers and cookies
  after `resolve`, and `hooks.server.ts` appends the D1 bookmark cookie). A `Response` from
  `stub.fetch` has immutable headers. The route therefore re-wraps it as
  `new Response(null, { status: 101, webSocket })`. Build step 0 proves this works through
  `hooks.server.ts` and the adapter. If it does not, the upgrade is answered inside `handle`, before
  `resolve`, after the same session check.
- **Chat already renders time after mount.** Bug 9(a) was fixed in stage 5. Bug 9(b), the replay
  from `seq = 0` on every open, is what decisions 7–9 close.
- **A removed member's HTTP reads** go through `ownerOf`, which trusts the session's active
  organisation. Whether Better Auth clears it on removal is not checked here. The socket does not
  depend on it (decision 6), but C checks it once. If the session keeps a stale organisation, that
  is a finding for the handover.

## Design notes

**A streamed turn, start to end.**

1. Sam posts. `post` commits, and `publish` sends `message` (`delivered`) to every socket. The alarm
   hands the turn on, `markThinking` commits, and `publish` sends `message` (`thinking`).
2. The consumer calls `turnContext`, which now also says `live: true`.
3. The consumer makes a `LiveRelay` for the root: `sayStream()`, a buffer, the 250 ms pacing, and the
   16-call budget. It passes `onText` to `think()`.
4. `think()` reserves, and the OpenRouter gateway runs `chat.converse` through the sealed connection
   with `onPartial`. The handler sends `stream: true`, reads OpenRouter's SSE, and hands each content
   delta up. The relay's lexer keeps the `say` characters and flushes them with
   `home.stream({ causeId, attempt: 1, seq, text })`. The home checks each socket's lease and sends
   `token`.
5. The stream ends. The handler returns `{ text, model, usage }`. The executor validates it and
   checks `text` equals the joined deltas. `think()` settles the ledger. The consumer parses the whole
   answer and calls `settle`. `publish` sends `message` (`answered`), then `message` (the reply). The
   client drops the preview for that `causeId` and shows the stored reply.

**A fallback mid-stream.** The first model fails part-way, and `think()` tries the next one. Its
deltas carry `attempt: 2`, and the relay restarts `seq` at 0. The client discards the attempt-1
preview on the first attempt-2 frame. The 16-call budget covers both attempts.

**A socket's life.**

1. The page loads with `opening`, which includes `head`.
2. The chat opens `/api/agents/<id>/live?after=<head>`.
3. The route checks session and membership, and calls `home.live(...)`. The home checks ownership,
   the cursor, and the limits. It accepts the socket with tag `viewer:<userId>` and attachment
   `{ v: 1, viewer, organizationId, until }`. It sends `ready { cursor, lease }`, then any feed
   changes after `after`, at most 50. More than 50 sets `ready.catchUp: false`, and the client
   pages `GET /messages?after=`.
4. The home hibernates while nothing happens.

**Membership lost mid-connection.** An admin removes Ana. Better Auth's hook calls
`closeLiveViewer`, which calls `dropViewer('user:<ana>')` on each of the organisation's agents. Each
home closes Ana's sockets `4403`. Ana's page shows "You are no longer a member of this organisation"
and stops both socket and polling. If the push failed, Ana's sockets stop at their lease: the next
frame due to them becomes a `4001` close, and her reconnect is refused `4403` by the member read.

## Rows and cost

**Rows.** Stage 8 writes no SQLite row anywhere. Checked per path in `rows-per-turn.test.ts`:

| Path                                    | Home rows  | Ledger rows | Note                                                  |
| --------------------------------------- | ---------- | ----------- | ----------------------------------------------------- |
| Plain chat turn, streamed to one socket | 24         | 7           | **31**, as stage 9 and 7. `stream` runs no SQL        |
| Forum turn, streamed                    | 33         | 7           | **40**, as before                                     |
| Mail- or webhook-started turn, streamed | as stage 7 | 7           | Stage 7's table, unchanged                            |
| Upgrade, `ready`, catch-up frames       | 0          | —           | Reads only. The attachment is socket state, not a row |
| `stream` (each call)                    | 0          | —           | No SQL                                                |
| `publish`                               | 0          | —           | Sends values already in memory                        |
| `opening`                               | 0          | —           | Reads only, about 230 rows read for a full page       |
| `messages/latest`                       | 0          | —           | Reads `limit + 1`                                     |
| `dropViewer`, lease end                 | 0          | —           | Socket closes only                                    |
| `setAlarm`                              | 0 new      | —           | The home arms no alarm for live chat                  |

**Requests and dollars per turn** (Workers Paid list prices, as `meters.ts`):

| Item                                 | Count                                  | Cost                                         |
| ------------------------------------ | -------------------------------------- | -------------------------------------------- |
| `stream` calls, a watched turn       | ≤ 16 (expected 6–12 for a 2–3 s reply) | ≤ 2.4 µUSD                                   |
| `stream` calls, an unwatched turn    | 0                                      | 0                                            |
| Frames out                           | any                                    | 0 (outgoing messages are not billed)         |
| Home duration between `stream` calls | idle, hibernation-eligible             | 0                                            |
| Estimated platform-paid, plain turn  | 31 rows + requests + Queue             | about 33 µUSD, plus at most 2.4 when watched |

**Per open chat, per hour:**

|                              | Stage 7 (polling)                     | Stage 8 (socket)                               |
| ---------------------------- | ------------------------------------- | ---------------------------------------------- |
| Worker requests, idle at 5 s | 720                                   | 0 (4 at most, on lease ends that meet a frame) |
| Home requests                | 720 (each poll is a home call)        | 1 upgrade, plus one per reconnect              |
| Session reads                | 720                                   | 1 per upgrade                                  |
| D1 reads                     | 0                                     | 1 member row per upgrade                       |
| Home duration while idle     | 0                                     | 0 (hibernated)                                 |
| Estimated cost               | about 108 µUSD in home requests alone | below 1 µUSD                                   |

**D1 reads after this stage.** Stage 6's table, plus:

| Caller         | Read                                  | Why it stays                                                                            |
| -------------- | ------------------------------------- | --------------------------------------------------------------------------------------- |
| Socket upgrade | one member row, the request's session | A long-lived grant must not rest on a cookie cache. At most about 4 per viewer per hour |
| Member removal | one directory page (≤ 5 agents)       | Closing the removed member's sockets. A rare admin action                               |

## Schema

```text
home            no migration. No table, column, or index. (item_locale_idx serves `latest`.)
ledger, rollup  no change
D1, KV, R2      no change
Queues          no change: the turn message is unchanged
wrangler        no change: no binding, class, secret, or code_update_strategy
package.json    preview:e2e gains --var REHEARSAL_STREAM_MS:40 (decision 14)
```

Shapes, frames, and queries are in [`models.md`](models.md).

## Build order (test-first)

0. **Spike (D, half a day, first).** Record each result in this plan.
   1. On `bun run preview:e2e`: a `101` from `AgentHome.fetch`, re-wrapped by a SvelteKit endpoint,
      reaches a browser through `hooks.server.ts` (bookmark cookie included) and
      `adapter-cloudflare`. Frames flow both ways. The fallback (answer in `handle` before
      `resolve`) is tried only if this fails.
   2. On `bun run dev`: the same upgrade crosses to the runtime Worker (`workers/auth-rate-limiter`)
      that hosts `AgentHome` there.
   3. Playwright 1.60 sees the frames (`page.on('websocket')`, `framereceived`), and
      `page.routeWebSocket` can stand in for the server and close with a chosen code.
   4. A recorded OpenRouter SSE stream (content deltas, `: OPENROUTER PROCESSING` comments, the
      final usage chunk, `[DONE]`), parsed by the new handler under workerd. One real streamed call
      on preview through the AI Gateway route if Sam provides a key, else the fixture only.
1. **Contracts (A's first commit, with B's port changes).** Everything in `models.md`'s "Shapes":
   frames, `liveRules`, the home RPCs (`live`, `stream`, `dropViewer`, `opening`, `latest`), the
   cursor errors, `TurnContext.live`, `StreamChunk`, `IntegrationOperation.streams`, `onPartial`, and
   `ThinkInput.onText(delta, attempt)`. B and C build against these with fakes.
2. **The home (A), in one sequence.**
   1. Tagged cursors and `invalid_cursor` on `messages`.
   2. `latest`.
   3. `opening`.
   4. Publish after commit, with a fake socket set in `memory-storage.testing.ts`.
   5. `fetch` and `live`: limits, attachment, `ready`, catch-up.
   6. `stream` and the lease.
   7. `dropViewer`.
   8. `webSocketMessage`, `webSocketClose`, and auto-response.
3. **Streaming (B), alongside A.**
   1. The executor's `streams` and `onPartial`, with the mismatch rule.
   2. The OpenRouter SSE handler against the fixture.
   3. `think()`'s attempt.
   4. The gateway pass-through.
   5. The fake gateway's pacing.
   6. `sayStream()` consumer use, `LiveRelay`, and its bounds.
   7. The meters.
4. **Edges (C), alongside A and B, wired when each lands.**
   1. The `live` route.
   2. `messages/latest`.
   3. `invalid_cursor` on `messages`.
   4. The page load on `opening`.
   5. `liveChannel` in the UI, the chat rewrite, approvals from frames, and "Load earlier messages".
   6. The `afterRemoveMember` hook and `closeLiveViewer`.
   7. The docs.
5. **Proof (D).**
   1. `rows-per-turn.test.ts` streamed cases.
   2. Unit tests, `bun run lint`, `architecture:check`, and svelte-check.
   3. The full E2E run.
   4. The browser check on preview, and the measurement table.

## Workstreams

The home (`agent-store.ts`, `agent-home.do.ts`) is again one sequential builder: every item in
section A touches the same RPC surface. Streaming lives in three other modules (`integrations`,
`thinking`, composition) and shares no file with the home, so it runs in parallel. The edges (routes,
page, UI, auth hook, docs) run in parallel against the contracts, and wire up as A and B land. Proof
is last.

| Workstream                                          | Owns                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Depends on                                                                                                                             | Runs in parallel with                                         |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| **A. The home: sockets, publish, history, cursors** | `src/lib/modules/agents/adapters/cloudflare/**` (`agent-home.do.ts`, `agent-store.ts`, `inbox-schema.ts`, `agent-homes.ts`, `memory-storage.testing.ts`, new `live-sockets.ts`, and their tests); `src/lib/modules/agents/domain/**` (new `live.ts` with frames and `liveRules`, new `say-stream.ts`, `message.ts`, `errors.ts`, and tests); `src/lib/modules/agents/ports/**` (`agent-homes.ts`, `turn-homes.ts`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Stage 7 committed (Needs Sam's OK, item 1)                                                                                             | B and C from A's first commit                                 |
| **B. Streaming: executor, thinking, relay, meters** | `src/lib/modules/integrations/**` (`application/execute-operation.ts`, `application/sealed-connection.ts`, `domain/integration-operation.ts`, `ports/integration-provider.ts`, `adapters/providers/openrouter/*`, and tests); `src/lib/modules/thinking/**` (`application/think.ts`, `ports/model-gateway.ts`, `adapters/openrouter/model-gateway.ts`, `adapters/in-memory/model-gateway.ts`, and tests); `src/lib/composition/thinking.ts`, `turns.ts`, `turns.test.ts`, new `live-relay.ts` and test, `meters.ts`, `meters.test.ts`; `package.json` (the `preview:e2e` var only); `docs/project/behaviour/thinking/*`                                                                                                                                                                                                                                                                                                                   | A's first commit for `TurnContext.live`, `StreamChunk`, and `sayStream`'s signature; the executor and thinking parts depend on nothing | A and C                                                       |
| **C. Edges: routes, page, UI, membership, docs**    | `src/routes/api/agents/[agent]/live/+server.ts` (new); `src/routes/api/agents/[agent]/messages/+server.ts`, new `messages/latest/+server.ts`; `src/routes/app/agents/[agent]/**`; `src/hooks.server.ts` (only if the spike needs the fallback); `src/lib/modules/agents/server.ts`, `client.ts`, `application/**` (an `opening` use case if the home port needs one), `ui/**` (new `live-channel.svelte.ts`; `agent-chat.svelte`, `agent-approvals.svelte`, `agent-home.svelte`); `src/lib/modules/auth/adapters/better-auth/create-auth.ts` and a new `ports/membership-events.ts`; new `src/lib/composition/live.ts` (`closeLiveViewer`, the route's upgrade helper); `src/lib/composition/agents-api.ts`; ADR 0003 (a note); `docs/architecture/scale.md` (rules 4 and 10, the authority ceiling, and the "one Worker" ceiling); `docs/neon/expo-client.md`; `docs/neon/questions.md` (a Q4 notice); `docs/project/behaviour/agents/*` | A's first commit (port shapes) for wiring; B's first commit for the `live` meter stream                                                | A and B; the wiring of each route waits for A's matching step |
| **D. Proof and measurement**                        | `tests/e2e/**` (new `agent-live.e2e.ts`; `agent-chat.e2e.ts` and `agent-actions.e2e.ts` updated where they poll); `src/lib/composition/rows-per-turn.test.ts`; this plan's spike results and measurement table; `features/agents/NEXT.md` (status, row 8, the decisions table); the next stage's handover                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | The spike depends on nothing. Running the suite needs A, B, and C merged                                                               | Spike and drafting: with A, B, and C. Running: alone, last    |

Rules that keep them apart:

- **Contracts first.** `models.md` is the interface. If a shape must change, its owner changes
  `models.md` in the same commit and tells the others.
- **No migration in this stage.** If A finds it needs one, stop and ask: the design says none.
- **`rows-per-turn.test.ts` belongs to D.** A and B run it and report numbers.
- **Module entry points belong to C.** A and B say what their modules export, and C adds it to
  `server.ts` and `client.ts`. The integrations module's own `server.ts` belongs to B.
- **Stage 7's files are not touched until stage 7 is committed.** Its build agents edit
  `agent-store.ts`, `agent-home.do.ts`, `deliver-outbox.ts`, `turns.ts`, `meters.ts`, and
  `agent-chat.svelte`.

## Measurements (filled in after the build)

Measured as stages 6 and 9 were: `rows-per-turn.test.ts` (replayed in Miniflare), and the `meter`
lines on `bun run preview:e2e` for the browser check.

| Measure                                                                                  | Budget      | After (replay) | After (preview) |
| ---------------------------------------------------------------------------------------- | ----------- | -------------- | --------------- |
| Home + ledger rows, plain turn, streamed to one socket                                   | 31          |                |                 |
| Home + ledger rows, forum turn, streamed                                                 | 40          |                |                 |
| Home + ledger rows, plain turn, no socket                                                | 31          |                |                 |
| Rows written by upgrade, `stream`, `publish`, `opening`, `latest`, `dropViewer`          | 0           |                |                 |
| `stream` calls per watched turn (fake model, 40 ms a word)                               | ≤ 16        |                |                 |
| `stream` calls per watched turn (real model, if a key)                                   | ≤ 16        |                |                 |
| Token frames per turn, and bytes per frame                                               | —           |                |                 |
| Send to first token frame (ms), and its split (Queue, `turnContext`, ledger, model TTFB) | —           |                |                 |
| Send to settled reply on the socket (ms)                                                 | —           |                |                 |
| Home calls for the agent page's first load (stage 7: 7)                                  | 1 + upgrade |                |                 |
| Rows read by `opening`, and by `latest` (50)                                             | —           |                |                 |
| HTTP requests per idle open chat over 10 minutes (stage 7: 120)                          | ≤ 1         |                |                 |
| Reconnect and catch-up after the preview restarts (ms, and messages missed: 0)           | 0 missed    |                |                 |
| Estimated platform-paid per watched plain turn (µUSD)                                    | ≤ 33 + 2.4  |                |                 |
| Spike: 101 through SvelteKit on preview; on dev; Playwright frames; SSE fixture          | —           |                |                 |

## Out of scope

- Typing indicators, presence, read receipts, or any frame the client sends.
- A live inbox, live trail, or live addresses or hooks. Those sections stay as loaded. The inbox
  still pages from its newest page.
- `notification` frames (Q3's activity feed) and Expo push notifications (`POST /api/devices`).
- Strict `invalid_cursor` for the inbox (`i<n>`) and keyset cursors (decision 8).
- Pushing to members on other organisations' agents, or across agents (each socket is one agent).
- Streaming for anything but a turn's `plan` thought. A granted action makes no model call and has
  no tokens.
- Native tool calling, more tools, voice.
- Any `code_update_strategy`, gradual-deployment settings, or the runtime Worker split (stage 10).
- Dropping the `thinking` status write (decision 15), and folding the ledger into the home (decision
  16).
- Deploying, and observing a real deploy against open sockets. That needs a production deploy
  (Needs Sam's OK, item 5).

## Needs Sam's OK

No binding, secret, Queue, class, migration, or `code_update_strategy`; nothing deleted.

1. **Commit stage 7 before stage 8's build starts** (git): stage 8 edits stage 7's files.
2. **Two Expo contract changes:** a bad `after` on `GET /messages` becomes `400 invalid_cursor`
   (today it silently replays); `token` frames are keyed by `causeId` plus `attempt`, not Q4's
   `messageId`. Untagged pre-stage-8 cursors keep working.
3. **An `auth` hook:** removing a member closes their sockets on the organisation's agents (one
   directory read and up to five home calls per removal).
4. **Check AI Gateway Guardrails in production:** if on, replies arrive unstreamed, as one piece.
   Keeping them is Sam's call; checking needs the dashboard.
5. **Deploying** stages 4–8 needs what stage 7 listed; stage 8 adds no prerequisite.
