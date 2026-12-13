---
fact: agents/chat
owner: agents
---

# Agents: chat

## Fact

A member talks to their organisation's agent by sending it messages, from the web console or the
Expo app. A message is stored once in the agent's home, with a `post` receipt, before anything
thinks about it. Delivery never waits for an answer. The message goes through the turns Queue to a
model on the agent's own key, within its budget, and never inside the home. The agent's answer is a
second message, written by `agent:<id>`, and its receipt is caused by the member's. The member's
message moves from `delivered` to `thinking`, then to `answered`, `refused`, or `failed`.

An open chat is live (stage 8). It opens on the latest 50 messages, read with everything else on
the agent's page in one call to the agent's home, and loads earlier ones 50 at a time. It then holds
one WebSocket to the home, which only receives: every new message, every status change, and every
approval is pushed to every member watching, in order. While the agent's model writes a reply, its
words appear as a preview, marked as being written; the stored reply replaces the preview when the
turn settles, and is the only version that counts. A preview shows only the reply's words, never
the model's JSON or a tool call, and is never stored or acted on.

Both clients can also catch up through one change feed, in which a status change counts as a
change. The web console polls it only while it has no open socket, and reconnects with backoff. A
chat that fell more than 50 changes behind starts over from the latest messages; it never walks
forward through everything it missed, and it never reloads the page. A cursor the conversation
never gave out is refused (`invalid_cursor`), never read as "from the start".

A socket is for one viewer and is checked like a request: the session, the member's row (read from
the database, not from a cached role), and the agent's own ownership check. Its grant lasts 15
minutes, then it reconnects and is checked again. Removing a member closes their sockets on all of
the organisation's agents at once.

The agent's own replies have the trust `self` (ADR 0005, amended): the next turn shows them to the
model as its own earlier words, never wrapped as untrusted content and never the cause of an action.
A reply written by a turn that read someone else's words is marked tainted, and so is any later turn
that reads it. A turn may propose one action (see `actions.md`).

Owner mail and an `instruction` hook's deliveries start the same turn (stage 7). The agent replies in
chat, never by email, and the reply says where the instruction came from: "Answering your email
“Create a forum”", or "Answering webhook Zapier: allotment form". A mail turn reads the nine chat
messages before it; a webhook turn reads none of them. The mail or delivery itself is not in the
chat, so the preview of its reply carries the same header from its first word.

Under `bun run dev` there is no Queue, and every message is answered "received".

## Examples

- Given a member sends "What can you do?" to Scout, they get it back at once as `delivered`, and
  the trail gains a `post` by `user:<id>` for `agent:<scout>/message/<id>`.
- Moments later, the message reads `thinking`, then `answered`, with Scout's reply below it. The
  reply's receipt is caused by the member's, at depth 1, and the trail gains no action.
- Given a send is retried with the same `clientId`, it is the same message and nothing is said
  twice. A different body under a used `clientId` is refused.
- Given Scout's budget is used, the message settles `refused` with the budget's reason, and no
  model is called.
- A blank message, or one over 4,000 characters, is refused, and nothing is stored.
- A member of another organisation can neither read nor send to Scout, and is told it does not
  exist. Their socket to Scout is closed with "not found" (`4404`) too.
- Given Scout's conversation has 300 messages, Sam's page opens on the latest 50, and "Load earlier
  messages" adds 50 more above each time, until the button is gone.
- Given Sam's page is open and he sends "What can you do?", his message reads `delivered`, then
  `thinking`, without a poll. Scout's reply appears word by word in a bubble marked as being
  written, then is exactly the stored reply, and his message reads `answered`.
- Given the model answers `{"say":"Creating the forum Allotment Swap.","actions":[…]}`, the preview
  shows "Creating the forum Allotment Swap." and never a brace. The stored reply, "Created the
  forum Allotment Swap (place:<id>)", replaces it.
- Given the first model fails part-way and the next one answers, the preview starts again with the
  second model's words; none of the first's remain.
- Given a guardrail blocks the answer after some of it was shown, the preview disappears when the
  message settles `refused`.
- Given Sam mailed Scout "Seed Swap ideas" with the page open, the mail does not appear in the
  chat; the preview is headed "Answering your email “Seed Swap ideas”", and so is the reply.
- Given Sam's connection drops while Scout answers, the page polls until it reconnects, then
  receives what it missed, and the reply appears once.
- Given 60 messages arrived while Sam was disconnected, the chat shows the newest 50 again and
  carries on from there; older ones are behind "Load earlier messages".
- Given Ana has Scout's page open and an admin removes her, her page says "You are no longer a
  member of this organisation" within a second, and neither reconnects nor polls.
- Given `GET /messages?after=garbage`, the answer is `invalid_cursor`, and nothing is replayed.

Source: `features/agents/stage2/docs/behavioural.md`, `features/agents/stage6/docs/behavioural.md`,
`features/agents/stage7/docs/behavioural.md`, `features/agents/stage8/docs/behavioural.md`,
contract `docs/neon/expo-client.md` ("Chat").
