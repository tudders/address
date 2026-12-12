# Agents — stage 8 behaviour

## Vocabulary

| Term               | Meaning                                                                                                                                |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| **Live socket**    | A viewer's open WebSocket to one agent's home (`GET /api/agents/<id>/live`). It only receives.                                         |
| **Frame**          | One JSON message the home pushes on a live socket: `ready`, `message`, `token`, `approval`, or `closing`.                              |
| **Token preview**  | The agent's reply as the model writes it, shown while it is written. It is never stored, and the settled reply replaces it.            |
| **Settled reply**  | The reply the home stored after the whole answer was validated and parsed. The only version that counts.                               |
| **Attempt**        | One model tried within a turn's thought. A fallback to the next model is a new attempt, and its preview replaces the last one.         |
| **Lease**          | How long a socket's grant lasts before the viewer must reconnect and be checked again: 15 minutes, or less if the session ends sooner. |
| **Feed cursor**    | Where a client is in the change feed (`after`). Every message and status change has one.                                               |
| **History cursor** | Where a client is in the conversation, scrolling back (`before`).                                                                      |
| **Head**           | The feed cursor of the newest change, at the moment it was read.                                                                       |
| **Fallback**       | Polling `GET /messages?after=` while no socket is open, as stage 2–7 clients do.                                                       |

## Definitions of done

1. As a member, I want to see my agent's reply appear as it is written, and then exactly the reply it
   stored.
2. As a member, I want my agent's page to open on the latest messages at once, however long the
   conversation, and to scroll back through older ones.
3. As a member, I want every status change and every approval to reach my open page without
   reloading or polling.
4. As an admin, I want someone I remove from the organisation to stop receiving anything from our
   agents at once.
5. As a client developer, I want a cursor I got wrong to be an error, never a silent replay of the
   whole conversation.
6. As the platform, I want live chat to add no row to any turn, a small bounded cost to a watched
   one, and nothing to an unwatched one.

## Acceptance examples

### The first read

- **One home call.** Given Scout's conversation has 300 messages, when Sam opens Scout's page, then
  the server makes one call to Scout's home before the shell is sent. The chat shows the latest 50
  messages, oldest at the top, and the pending approvals, inbox, addresses, hooks, and trail are
  filled from the same call.
- **A member sees hooks, never a secret.** Given Ana is a `user` member, her page's first read
  returns the same hook list Sam's does (to whom, trust, scope, cap, URL, turns today), as stage 7's
  page does, without Issue, Revoke, or "Show secret". No hook secret, and no legacy secret, is in
  her page or in any frame. Sam's page has the controls; his "Show secret" on the `legacy` hook
  still reads `GET /api/agents/<id>/hook`.
- **A long mailbox does not slow the chat.** Given Scout has received 100,000 mails and 300 chat
  messages, the first read and every "Load earlier messages" read the same number of rows as with
  no mail at all (the scan guard's mailbox history).
- **Scroll back.** Given the 300 messages, when Sam presses "Load earlier messages", the chat calls
  `GET /messages/latest?before=<older>` and adds 50 older messages above, in order. After six pages
  the button is gone (`older: null`).
- **No replay on open.** Given the 300 messages, opening the page never requests
  `GET /messages` with no `after`.

### Live

- **Connected.** Given Sam's page has loaded, the chat opens `/api/agents/<id>/live?after=<head>`.
  The first frame is `ready` with a cursor and a lease. While it stays open, the page sends no
  `GET /messages` requests.
- **Status pushed.** Given the socket is open, when Sam sends "What can you do?", his message
  appears as `delivered`, then `thinking`, each from a `message` frame. No poll is made.
- **Tokens.** Given the agent's turn is watched, the reply appears word by word in a bubble marked
  as being written. When the turn settles, the bubble shows exactly the stored reply, and Sam's
  message shows `answered`.
- **Only the reply's words.** Given the model answers
  `{"say":"Creating the forum Allotment Swap.","actions":[{"tool":"create_forum",…}]}`, the preview
  shows "Creating the forum Allotment Swap." and never a brace, a key, or the tool call. The settled
  reply, "Created the forum Allotment Swap (place:<id>)", replaces it.
- **A plain-text answer.** Given the model answers plain text (not JSON), the preview shows that
  text as it arrives, and the settled reply is the same text.
- **Fallback to the next model.** Given the first model fails part-way through its answer and the
  second answers, the preview restarts with the second model's words. None of the first model's
  words remain once the second begins.
- **Refused after tokens.** Given a guardrail blocks the answer after some preview text was shown,
  the preview disappears when Sam's message settles `refused`, with its reason. No reply is stored.
- **Mismatched stream.** Given a provider's streamed text differs from the whole answer it returns,
  the attempt fails as a provider error. Nothing from it is stored, and its preview is replaced or
  dropped as above.
- **Watched by two.** Given Sam and Ana both have Scout's page open, both see the same frames in the
  same order, including Sam's own message and the tokens.
- **Answering mail (stage 7).** Given Sam mailed Scout "Seed Swap ideas" and has its page open, the
  mail itself does not appear in the chat. The preview appears as an agent bubble headed "Answering
  your email "Seed Swap ideas"" from the first `token` frame (its `answering`), and the settled
  reply, with the same header, replaces it.
- **Answering a webhook.** Given an `instruction` hook given to "Zapier: allotment form" starts a
  turn while Sam watches, the preview is headed "Answering webhook Zapier: allotment form".
- **A refused arrival is told in chat.** Given that hook asks for a forum outside its scope, no
  action runs, and a reply giving the reason arrives as a `message` frame (with `answering`),
  replacing any preview. The delivery's own status change sends no frame.
- **Arrivals that start nothing send nothing.** Given mail from a stranger arrives, or a hook's
  delivery is over its daily cap, no frame is sent to any socket.
- **Approval pushed.** Given Ana asks for a public forum, when the turn waits for an admin, every
  open page receives an `approval` frame. Sam (an admin) sees the card with Grant and Revoke, and Ana
  sees it without them. When Sam grants it, the card's status changes on both pages, and the follow-up
  reply arrives as a `message` frame.
- **Who asked, on a live card.** Given the approval was asked for by Ana in chat, the card names
  her as the loaded list does; by mail from `ana@example.com`, it shows that address; by the hook
  given to "Zapier: allotment form", it shows "Zapier: allotment form".
- **Nobody watching.** Given no socket is open, a turn makes no `stream` call and writes the same
  rows as in stage 7.
- **The socket only listens.** Given a client sends anything but `ping` on the socket, the socket is
  closed `4400` (`receive_only`). `ping` is answered `pong` without waking the home.

### Reconnecting and the fallback

- **Dropped and caught up.** Given Sam's socket drops (code 1006) while Scout's reply settles, the
  page polls until it reconnects. When it reconnects with `after=<last cursor>&resume=1006`, it gets
  `ready` and then the changes it missed, and the reply appears once.
- **Far behind.** Given more than 50 changes happened while Sam was disconnected, `ready` says
  `catchUp: false`. The page reloads the chat from `GET /messages/latest` (the newest 50) and
  reconnects with its `head`. It does not page `GET /messages?after=` forward through everything it
  missed; older messages are behind "Load earlier messages".
- **Backoff.** Given the socket cannot connect, the page retries after about 1, 2, 4, 8, 16, then 30
  seconds, and polls meanwhile (1 s while a reply is owed, 5 s otherwise, only while the tab is
  visible).
- **Never a full reload.** Given any of the above, the page never reloads the document.
- **Deploy (today).** Given Scout's home is idle and hibernated when the app is deployed, Sam's
  socket stays open and the next frame arrives from the new code. Given the home is busy past the
  platform's 300-second window, the socket closes, and the page reconnects and catches up as above.

### Auth on the socket

- **Signed out.** Given no session cookie, the upgrade is accepted and closed `4401`
  (`unauthenticated`). The page asks Sam to sign in and stops reconnecting and polling.
- **Another organisation's agent.** Given Bob is a member of another organisation, his upgrade to
  Scout is closed `4404` (`not_found`), the same as for an agent that does not exist.
- **Not a member.** Given a session whose active organisation Bob no longer belongs to, the upgrade
  is closed `4403` (`not_a_member`). The member row is read from D1, so a role cached in the cookie
  does not let him in.
- **Removed mid-connection.** Given Ana has Scout's page open, when an admin removes her from the
  organisation, her socket closes `4403` within a second, before any further frame is sent to it. Her
  page says she is no longer a member and stops reconnecting and polling. Her sockets on the
  organisation's other agents close the same way.
- **Lease end.** Given Sam's socket has been open 15 minutes, the next frame due to it is replaced
  by a close `4001` (`lease_ended`). The page reconnects at once, passes the checks again, and
  receives that frame in the catch-up.
- **Lease and sign-out.** Given Sam signs out in another tab, his open socket receives nothing after
  its lease ends, and its reconnect is closed `4401`.
- **Too many.** Given Sam opens a sixth tab on Scout, his oldest Scout socket closes `4002`
  (`replaced`). Given 100 sockets are open on Scout's home, the 101st is closed `4429`.

### Cursors

- **Unreadable `after`.** Given `GET /messages?after=garbage`, the answer is `400 invalid_cursor`
  "That cursor did not come from this conversation. Start again from the latest messages." Nothing
  is replayed.
- **Another agent's cursor.** Given a feed cursor from Wren's conversation, used on Scout, the answer
  is `400 invalid_cursor`.
- **A cursor from the future.** Given a well-formed cursor ahead of Scout's head, the answer is
  `400 invalid_cursor`.
- **The wrong kind.** Given a history cursor passed as `after`, or a feed cursor as `before`, the
  answer is `400 invalid_cursor`.
- **On the socket.** Given an upgrade with a bad `after`, the socket closes `4400`
  (`invalid_cursor`), and the page reloads its history with the latest read, not the document.
- **Old cursors still work.** Given a cursor issued before stage 8 (no tag) that is not ahead of the
  head, `GET /messages?after=` answers as before.
- **No cursor.** Given `GET /messages` with no `after`, the feed starts from the beginning, as
  documented.

### Rows and cost

Counted by `rows-per-turn.test.ts`, home plus ledger, on a later turn:

- **A plain turn streamed to an open socket:** **31**, as with no socket.
- **A forum turn streamed:** **40**, as with no socket.
- **A public forum that waits for an admin:** **39**.
- **Mail- and webhook-started turns:** stage 7's numbers, unchanged by a socket: owner mail 31
  plain and 40 forum; webhook 28 plain, 37 post, and 36 refused out of scope (its reply is published
  at no extra row).
- **The upgrade, `stream`, frames, `opening`, `latest`, `dropViewer`, a lease end:** 0 rows each.
- **Reads that do not grow.** `opening`, `latest`, the strict `messages` check, and the upgrade's
  catch-up read the same number of rows at 1,000 and 100,000 history rows, in a chat-heavy, a
  mixed, and a mail-only home (the scan guard).
- **`stream` calls:** at most 16 per turn, none when nobody watches, and never more than one in
  flight. The `interaction` point's `liveCalls` reports them.

### Meters

- **A watched turn.** Its `interaction` point has `liveCalls` > 0 and a `firstTokenMs`, measured
  from when the home stored the root (a mail's or a delivery's arrival included), and its `channel`.
- **An unwatched turn.** `liveCalls: 0`, `firstTokenMs: null`.
- **Every upgrade.** One `live` point: `opened`, or the refusal, with `resumeCode` and `gapMs` as
  the client reported them.
- **No private text.** No point carries a viewer id, a message body, or a token.

## Never

- A token is stored, parsed for actions, or acted on.
- A preview stays on screen after its turn settled, or shows text the settled reply does not
  include, once the settled reply has arrived.
- The model's JSON, keys, or tool calls are shown as a preview.
- Any part of live chat writes a SQLite row, arms an alarm, or adds a row to a turn.
- A turn that no one watches makes a `stream` call.
- The home holds a timer, an open RPC session, or an outgoing socket that keeps it from hibernating.
- A socket is accepted without a session, a member row read from D1, and the home's ownership
  check, or keeps receiving after its viewer was removed or its lease ended.
- A frame, `opening`, or anything the page loads carries a hook secret or the legacy secret, or
  anything a member may not read.
- A read stage 8 adds reads more rows as history grows, or a client pages forward through
  everything it missed.
- An arrival's own status change, or an arrival that starts no turn, sends a frame.
- An unreadable, foreign, or future chat cursor replays the conversation.
- The agent page loads a conversation from its first message.
- The page reloads the document to recover a socket.
- Every stage 1–7 and stage 9 "Never" still holds.
