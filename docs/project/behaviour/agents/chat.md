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
message moves from `delivered` to `thinking`, then to `answered`, `refused`, or `failed`. Both
clients catch up through one change feed, in which a status change counts as a change.

The agent's own replies have the trust `self` (ADR 0005, amended): the next turn shows them to the
model as its own earlier words, never wrapped as untrusted content and never the cause of an action.
A reply written by a turn that read someone else's words is marked tainted, and so is any later turn
that reads it. A turn may propose one action (see `actions.md`).

Owner mail and an `instruction` hook's deliveries start the same turn (stage 7). The agent replies in
chat, never by email, and the reply says where the instruction came from: "Answering your email
“Create a forum”", or "Answering webhook Zapier: allotment form". A mail turn reads the nine chat
messages before it; a webhook turn reads none of them.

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
  exist.

Source: `features/agents/stage2/docs/behavioural.md`, `features/agents/stage6/docs/behavioural.md`,
`features/agents/stage7/docs/behavioural.md`,
contract `docs/neon/expo-client.md` ("Chat").
