# Agents — stage 8 end-to-end proof

Files: new `tests/e2e/agent-live.e2e.ts`. `agent-chat.e2e.ts`, `agent-actions.e2e.ts`, and
`agent-mail-hooks.e2e.ts` keep their journeys and read replies from the page as before. They must
pass with the socket open and with it blocked. Stage 7's "hooks are an admin to change: a member
sees them, without secrets or controls" must pass unchanged on the page built from `opening`. Stage
1–7 and stage 9 suites are otherwise unchanged. All run against `bun run preview:e2e`
(`wrangler.local.jsonc`, `APP_ENV=test`, `DEV_OTP=111111`), where the turns Queue and its consumer
run locally, an agent with no key gets the fake model, and `REHEARSAL_STREAM_MS=40` paces the fake
model's words so tokens can be seen.

## How WebSockets are tested in Playwright

Playwright 1.60 gives three tools. Each journey below uses the one that fits:

1. **Observe the page's own socket.** `page.on('websocket', ws => …)` fires when the page opens
   `/live`. `ws.on('framereceived', ({ payload }) => …)` sees every frame, and `ws.on('close')`
   sees the close. A helper collects frames, parsed as JSON, into an array per socket, and
   `expect.poll(() => frames.filter(…))` waits for a frame without a fixed sleep. This proves what the
   page actually receives and renders.
2. **Open a socket by hand, in the page.** `page.evaluate` runs
   `new WebSocket(location.origin.replace('http', 'ws') + '/api/agents/<id>/live?after=…')` in the
   signed-in page, so the browser sends the session cookie exactly as the app does. It resolves with
   the frames and the close event (`code`, `reason`). It is used for:
   - close codes: `4401` from a signed-out context, `4403`, `4404`, and `4400` for a bad `after`;
   - `receive_only`;
   - the per-viewer and per-home limits;
   - the `ping` and `pong`.

   The browser API exposes the close code, which is why refusals are accepted and closed rather than
   rejected with HTTP.

3. **Stand in for the server.** `page.routeWebSocket('**/api/agents/*/live**', route => …)`:
   - `route.connectToServer()` passes frames through, and lets the test close the page's side with a
     chosen code (`route.close({ code: 1006 })` is not allowed by the API, so use `1012`, "service
     restart", which the client treats like 1006);
   - not connecting at all, then `route.close({ code: 1011 })`, makes the socket fail every time.

   This simulates a deploy reset and a network that blocks sockets, so reconnect, catch-up, and the
   polling fallback can be proved without restarting the server.

Turns are asynchronous. Tests wait with `expect.poll` or `expect(locator).toHaveText`, never a fixed
sleep. To prove that **nothing** arrived (no frame after removal, no `stream` call when unwatched),
a test uses a fence: another socket, or another member's page, that does see a later frame, which
orders the check after the event. Requests are counted with `page.on('request')`, filtered to
`/api/agents/<id>/messages`.

The fake model's answers are known: "What can you do?" gets the rehearsal text (plain, 14 words),
and "Create a forum called <X>" gets `{"say":"Creating the forum <X>.","actions":[…]}`. The
paced fake keeps stage 7's rule of reading the instruction under a mail's or a webhook's header
(`From: …`, `Webhook "…"`), through paragraphs and lines.

**A preview is a prefix, never the whole reply.** The relay has no timer (models.md, "The relay",
as built): it sends when a word arrives and 250 ms have passed since its last call began, so the
words of the last quarter second are never a `token` frame and the settled reply carries them. At
40 ms a word the rehearsal reply (0.52 s) gives two or three token frames, and a forum turn's `say`
gives one or two ("Creating", then usually " the forum <X>."). Every assertion on streamed text is
therefore "the frames' text, joined, is a non-empty prefix of the reply's words". A preview also
lives for about half a second, so a test records it with a `MutationObserver` as it changes and
does not look for it afterwards.

Mail and webhooks are sent as `agent-mail-hooks.e2e.ts` sends them: mail to the local endpoint
`POST /cdn-cgi/handler/email?from=…&to=…` (wrangler 4.110; `preview:e2e` sets
`AGENT_EMAIL_DOMAIN:agents.test`), and deliveries signed as Standard Webhooks v1 with the secret the
test's admin was given once.

| Journey                             | Definition of done | Acceptance examples                                                                                              | States covered                       |
| ----------------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| Open on the latest messages         | 2                  | One home call; Scroll back; No replay on open                                                                    | Long history, paging, end of history |
| Live reply with tokens              | 1, 3               | Connected; Status pushed; Tokens; A plain-text answer                                                            | Streaming, settled                   |
| Forum turn: words, not JSON         | 1                  | Only the reply's words                                                                                           | Streaming JSON, replacement          |
| Approval pushed to two members      | 3                  | Watched by two; Approval pushed; Who asked, on a live card; A member sees hooks, never a secret                  | Two viewers, admin and member        |
| Live replies to mail and webhooks   | 1, 3               | Answering mail; Answering a webhook; A refused arrival is told in chat; Arrivals that start nothing send nothing | Arrival roots, headers, refusals     |
| Dropped socket, deploy-like close   | 3                  | Dropped and caught up; Backoff; Far behind                                                                       | Reconnect, catch-up, reload          |
| Sockets blocked: polling fallback   | 3                  | Backoff; Never a full reload                                                                                     | Fallback                             |
| Socket auth                         | 4                  | Signed out; Another organisation's agent; Not a member                                                           | Refusals                             |
| Removed mid-connection              | 4                  | Removed mid-connection                                                                                           | Membership lost                      |
| Cursors refuse                      | 5                  | Unreadable `after`; Another agent's cursor; A cursor from the future; The wrong kind; On the socket; No cursor   | Errors                               |
| The socket only listens, and limits | 6                  | The socket only listens; Too many                                                                                | Protocol                             |

## Journey: open on the latest messages

Sam births Scout. The test posts 55 chat messages through `POST /api/agents/<id>/messages` (each
with its own `clientId`; the fake model answers each, so there are 110 messages; as built, down
from 120 to keep the suite short, and still two full pages and a part). Sam opens Scout's page. The
chat shows the latest 50, oldest at the top, and the newest is the last reply. The request log
shows no `GET /messages` and no `GET /messages/latest` at all, and the socket is sent `ready` and
nothing else: nothing replays on open. Sam presses "Load earlier messages" twice. The first press
adds the 50 before, the second the last 10, in order, with no duplicate ids (checked against the
history read through the API), and the button disappears at the start. A unit test
(`agent-page.test.ts`, with a counting fake home) asserts that the page load makes one home call.
E2E cannot count Durable Object calls.

## Journey: live reply with tokens

Sam opens Scout's page. The page's socket's first frame is `ready`. Sam sends "What can you do?".
The frame log shows, in order:

- `message` with his message `delivered`, then `thinking`;
- two or three `token` frames for `causeId = <his message id>`, attempt 1, seq 0, 1, …, whose text,
  joined, is a prefix of the reply;
- `message` with his message `answered`;
- `message` with the reply, `causeId` his message.

While the tokens arrive, the page shows an agent bubble whose text grows and which is marked as being
written (`aria-busy="true"`). After the reply frame there is exactly one agent bubble for that
message, and its text equals the stored reply's body (checked against
`GET /messages/latest`). Between sending and the reply, the request log shows no `GET /messages`.

## Journey: forum turn, words not JSON

Sam sends "Create a forum called <unique>". The `token` frames' text, joined, starts with "Creating"
and is a prefix of "Creating the forum <unique>." (one or two frames: see "A preview is a prefix"),
and none contains `{`, `"say"`, or `create_forum`. The settled reply "Created the forum <unique>
(place:<id>)" replaces the preview. The place exists (`GET /api/places/<id>`).

## Journey: approval pushed to two members

The admin invites Ana as a `user`. Both have Scout's page open, in two browser contexts. Ana's page
lists Scout's hooks (from the one `opening` call) with no Issue or Revoke control, and its HTML
contains no `whsec_` string. Ana sends "Create a public forum called <unique>". Both sockets receive the same `message` frames in the same
order. Both receive an `approval` frame with status `pending`. Sam's page shows the card with Grant
and Revoke, and Ana's without them; both name Ana as who asked, as the loaded list does. Sam grants. Both receive `approval` with status `granted`, then
the follow-up reply as a `message` frame. On both pages the card leaves the list and a status line
says "Granted. The agent will act shortly." (as built: a decided approval leaves the list, as since
stage 6). Neither page reloads.

## Journey: live replies to mail and webhooks

Sam has Scout's page open. The test mails Scout from Sam's address, subject "Seed Swap ideas", body
"What can you do?". The frame log shows no `message` frame for the mail itself. It shows `token`
frames whose `causeId` is the mail's item id and whose `answering` is
`{ channel: 'email', label: 'Seed Swap ideas' }`, and the page shows a preview headed "Answering
your email "Seed Swap ideas"" (`data-testid="chat-answering"`) while `aria-busy="true"`. Then a
`message` frame with the reply, the same `causeId` and `answering`, replaces it: one agent bubble.

The admin issues an `instruction` hook given to "Zapier: <unique>", scoped to one place, and the
test delivers "Create a forum called <other>" outside that scope. A `message` frame brings a reply
giving the reason, headed "Answering webhook Zapier: <unique>", and no place is created. Then mail
from a stranger and a delivery to a `content` hook arrive: a fence (Sam's own chat message, which
does produce frames) shows that neither sent a frame. (As built these are two tests: the mail
journey with the stranger's mail, and the webhook journey with the `content` delivery.)

## Journey: dropped socket, deploy-like close

The test routes `/live` through `page.routeWebSocket` with `connectToServer()`. After `ready`, it
closes the page's side with `1012`. Then it posts a chat message for Sam through the API, and the
fake model answers it. The page must:

- poll while disconnected;
- reconnect with `after=<its last cursor>&resume=1012&gap=<ms>`;
- receive `ready` and the missed `message` frames;
- show the message and the reply once each.

The `meter` log on preview shows a `live` point with `resumeCode: 1012`.

As built, the first reconnect comes after about a second, before the page's idle poll (5 s) is due,
so this journey shows catch-up by the socket alone (`catchUp: 2` on the `live` point: the message
and its reply); polling while disconnected is the next journey's.

Then far behind: the test turns away every attempt (`1011`), marks the tab hidden so that nothing
polls, closes the page's side again, and posts 30 chat messages through the API (the fake model
answers each: 60 changed rows, more than the 50 a socket catches up). It then lets the page
reconnect. `ready` says `catchUp: false`. The page requests `GET /messages/latest` once and
reconnects with `after=<its head>` and no `resume`; the request log shows no `GET /messages?after=`
paging. The chat shows the newest 50, ending with the last reply.

## Journey: sockets blocked, polling fallback

The test routes `/live` and closes every attempt with `1011` without connecting. Sam sends "What can
you do?". The reply appears through polling (`GET /messages?after=` requests are seen at about 1 s
while it is owed). Reconnect attempts are spaced further apart each time (at least 1 s, then 2 s,
then 4 s). The document never reloads (`page.on('framenavigated')` sees only the first navigation).

## Journey: socket auth

- From a new browser context with no session, an in-page socket to Scout's `/live` closes `4401`
  with a `closing` frame `unauthenticated`.
- Bob, signed in to his own organisation, opens a socket to Scout. It closes `4404`.
- An agent id that was never born closes `4404`. Rule 11: the home stores nothing, and its row
  counts are checked in `agent-store.test.ts`, not here.

## Journey: removed mid-connection

Ana and Sam both have Scout's page open. The admin removes Ana through the organisation settings.
Ana's socket closes `4403` (`not_a_member`). Her page says she is no longer a member, and the request
log shows no further `/live` or `/messages` request from her page. Sam then sends a message (the
fence). Sam's socket receives its frames, and Ana's socket, already closed, received nothing after
the close. A second agent of the organisation, open in a third tab of Ana's, closes the same way.

As built: Ana's page socket is observed, and two more sockets of hers are opened by hand in her page
(one on Scout, one on Wren, a second agent) so that their close codes can be read: both `4403`. A
socket she opens afterwards is refused `4403`. Her page says so within 5 s of the admin's click
(measured: under 1 s).

**Plain HTTP follows (added 2026-12-13).** The removal also clears the organisation from each of
her sessions that had it active (`create-auth.ts`, `afterRemoveMember`). Her browser may read the
session from its cookie cache for up to 60 s (`cookieCache.maxAge`), so the test deletes that
cookie (`…session_data`) instead of waiting. Then `GET /messages`, `GET /messages/latest`, and
`POST /messages` on Scout answer `403 no_organisation`; `GET /api/auth/get-session` still names
her, with no active organisation; opening Scout's page again answers 404 (the app gives her an
organisation of her own, where Scout is not found), and the API then answers `404 not_found`.

## Journey: cursors refuse

Through `request` (API context, signed in as Sam):

- `GET /messages?after=garbage` → `400 invalid_cursor`.
- A cursor taken from Wren's `GET /messages` (a second agent of the same organisation), used on
  Scout → `400`.
- Scout's head cursor with its number raised by a thousand (re-encoded by the test) → `400`.
- A history `older` cursor as `after` → `400`. A feed cursor as `before` → `400`.
- `GET /messages` with no `after` → `200`, starting from the first message.
- An in-page socket with `after=garbage` closes `4400` (`invalid_cursor`).

## Journey: the socket only listens, and limits

An in-page socket sends `ping` and receives `pong`. It then sends `hello` and is closed `4400`
(`receive_only`). Sam opens six in-page sockets to Scout: the first closes `4002` (`replaced`) when
the sixth opens. The 100-socket home limit is proved in `agent-store.test.ts` with a fake socket set,
not in E2E.

As built this is one test with the socket auth journey, which also proves the Origin check: a
handshake sent as plain HTTP with Sam's cookies and `Origin: https://evil.example` answers
`403 forbidden_origin`; with the app's own origin, or with none, it answers `101`; a plain `GET`
answers `426 upgrade_required`.

## As built (workstream D, 2026-12-13)

`tests/e2e/agent-live.e2e.ts`, ten tests:

| Test                                                                        | Journeys above                                                      |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| a reply streams in and the stored reply replaces it; a forum turn shows …   | Live reply with tokens; Forum turn: words, not JSON                 |
| an approval is pushed to every member watching, and says who asked          | Approval pushed to two members                                      |
| a turn started by mail is previewed under its header; mail that starts …    | Live replies to mail (and a stranger's mail, by the fence)          |
| a webhook turn refused out of scope is told live under its header; …        | Live replies to webhooks (and a `content` delivery, by the fence)   |
| the chat opens on the latest messages and loads earlier ones, never …       | Open on the latest messages                                         |
| a cursor this conversation never gave out is refused, never replayed …      | Cursors refuse (HTTP and socket; an empty `?after=` is refused too) |
| a dropped socket reconnects from its cursor and misses nothing; far behind… | Dropped socket, deploy-like close                                   |
| with sockets blocked the chat falls back to polling, backs off, and never … | Sockets blocked: polling fallback                                   |
| a removed member is closed out of every agent at once, and cannot come back | Removed mid-connection (sockets, then plain HTTP)                   |
| the socket is the app's own members' alone, and only listens                | Socket auth; the Origin check; The socket only listens, and limits  |

How the three tools behaved (spike step 0.3, Playwright 1.60):

- `page.on('websocket')` fires for the page's own socket **and** for sockets a test opens in the
  page, with every frame in `framereceived` (the `pong` included, as text). It does not fire for a
  socket taken over by `page.routeWebSocket`; there the route's `server.onMessage` sees the frames.
- `route.close({ code: 1012 })` on a connected route reaches the page as that code (`resume=1012`
  on the next upgrade); closing without connecting (`1011`) reaches it as `1011`.
- The browser reports the server's 4xxx codes and reasons on `close` (`4400`, `4401`, `4403`,
  `4404`, `4002`). The by-hand sockets ping once, as the client does, and close at once.

`agent-chat.e2e.ts`, `agent-actions.e2e.ts`, and `agent-mail-hooks.e2e.ts` needed no change: they
read replies through the API or the rendered chat, which the socket now fills. The whole suite is
72 tests.

## Manual browser check

On `bun run preview` with a fresh local database and `REHEARSAL_STREAM_MS=60` (slow enough to see),
signed in as an admin, in a desktop and a 390 px wide window, light and dark:

1. Birth Scout and send twenty messages. Reload the page once by hand to see the first read: the
   latest messages at once, scrolled to the bottom, with no flash of the oldest. Load earlier messages
   until the start. Scroll position stays where it was after each load.
2. Open DevTools → Network → WS. One `/live` socket, with frames listed under Messages. The Fetch/XHR
   filter shows no `/messages` polling while it is open.
3. Send "What can you do?". Watch the reply stream in, then settle. The bubble does not jump or
   flicker when the stored reply replaces the preview. The status line goes `delivered`, `thinking`,
   `answered`.
4. Send "Create a forum called Allotment Swap". The preview never shows JSON.
5. With a screen reader (NVDA or VoiceOver), confirm that the streaming bubble is not announced
   token by token, and that the settled reply is announced once (`aria-live="polite"` on the list,
   `aria-busy="true"` on the bubble while it streams).
6. In a second browser, sign in as a `user` member and open Scout. Ask for a public forum. The
   approval card appears in both windows, with buttons only for the admin. Grant it from the admin
   window by keyboard alone.
7. Toggle DevTools "Offline" for ten seconds, then back. The page shows that it is reconnecting,
   polls nothing while offline, reconnects, and catches up.
8. Stop and restart `bun run preview` while the page is open (a stand-in for a reset by deploy). The
   page backs off, falls back to polling when the server is back, reconnects, and misses nothing.
9. Remove the member from the second browser's organisation. Their page says so within a second.
10. Watch the console: no errors from the app, and no full-page reload at any step.
11. Copy the `meter` lines for steps 3, 4, and 7 into the measurement table in
    [`plan.md`](plan.md): `liveCalls`, `firstTokenMs`, the rows, and the `live` points.

## Not covered by E2E

- **Rows.** `rows-per-turn.test.ts` replays a plain and a forum turn with a fake socket open and with
  none, and asserts 31 and 40 combined in both cases (39 for a public forum that waits). It replays
  stage 7's arrival turns with a socket open and asserts their numbers unchanged (owner mail 31 and
  40; webhook 28, 37, and 36 refused out of scope). It also asserts 0 rows for `latest`, `opening`,
  the upgrade, `stream`, `publish`, and `dropViewer`.
- **Rows read.** `scan-guard.test.ts` runs `latest (first page)`, `latest (an older page)`,
  `messages (strict, from a cursor)`, `opening`, and `live catch-up (from a cursor)` in the mixed,
  mission, and mailbox histories, and they must be bounded at 1k against 10k (default) and 100k
  (`SCAN_GUARD=full`), not offenders and not `capped`.
- **`turnContext`'s new fields.** `turn-context.test.ts`: `receivedAt` is the root's stored time;
  `answering` is null for chat, the subject for owner mail, and the `givenTo` for a hook (the hook
  row read once); rows read unchanged.
- **The executor's streaming rule.** `execute-operation.test.ts`:
  - partials only for an operation with `streams`, and only with `onPartial`;
  - the whole output validated after partials;
  - a stream that disagrees with its output fails `provider-error`;
  - a throw mid-stream maps to a failure.
- **OpenRouter SSE.** The provider's tests replay a recorded stream (comments, deltas, a usage chunk,
  `[DONE]`), a mid-stream `error` chunk, and an unstreamed JSON body (Guardrails on).
- **Attempts.** `think` tests: a first model that streams then fails, and a second that answers. Every
  delta is tagged with its attempt.
- **`sayStream()`.** `say-stream.test.ts` covers:
  - `say` first, last, or absent;
  - escapes split across deltas, and unicode escapes;
  - a nested `"say"` inside an action, which is never emitted;
  - plain text;
  - the length cap.
- **The relay's bounds.** `live-relay.test.ts` with a fake clock covers:
  - one call in flight;
  - 250 ms pacing;
  - the 16-call budget across attempts;
  - stopping on `watching: 0` and on a throw;
  - `close()` awaiting the last call;
  - an unwatched turn (`live: false`) making no call.
- **Publish after commit.** `agent-store.test.ts`:
  - a rolled-back transaction publishes nothing;
  - a retried `post` publishes nothing;
  - `settle` publishes the root and then the reply;
  - on an arrival root: an answer, a refused or failed `settle`, and a `propose` refused at the gate
    each publish only the reply, with `answering`; the root is never published;
  - `admit`, `arrive`, `receiveHook` (capped included), `issueHook`, `revokeHook`, `markThinking` on
    an arrival, and the alarm's arrival pass moving past chat rows publish nothing;
  - `propose` waiting publishes the approval as an `ApprovalView`, and `complete` republishes it with
    its destination;
  - no published value carries a secret (a hook issued in the same test, its secret searched for in
    every frame);
  - the queue empties with no sockets.
- **`opening`.** `agent-store.test.ts` and the page load's unit test: the same answer for an admin
  and a member, hooks as `Page<ListedHook>` with `legacy` in it and no `secret` field anywhere, and
  one home call per load.
- **Who asked.** `initiator-label` unit test: `user:`, `person:`, `hook:` on the page's hooks, and a
  hook not on that page.
- **The lease and `dropViewer`.** `agent-home` tests with a fake socket set and clock: a send past
  `until` becomes `4001`; `dropViewer` closes only that viewer's sockets.
- **Upgrade auth in the route.** Route tests:
  - the member row is read even when the session's cookie cache carries a role;
  - each refusal's close code;
  - `426` for a plain GET;
  - `503` when the home is unreachable.
- **The membership hook.** `create-auth` and `composition/live.ts` tests: `afterRemoveMember` calls
  `closeLiveViewer` once, with the organisation and user, and a failure there does not fail the
  removal.
- **A real deploy against open sockets.** It cannot be reproduced locally. The `live` stream's
  `resumeCode` after the first production deploy is the measurement (plan, Needs Sam's OK item 5).
