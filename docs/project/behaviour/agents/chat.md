---
fact: agents/chat
owner: agents
---

# Agents: chat

## Fact

An owner talks to their agent by sending it messages, from the web console or the Expo app. A
message is stored once in the agent's home, with a `post` receipt, before anything thinks about it.
Delivery never waits for an answer. The agent's answer is a second message, written by
`agent:<handle>`, and its receipt is caused by the owner's. The owner's message moves from
`delivered` to `answered`, `refused`, or `failed`. Both clients catch up through one change feed,
in which a status change counts as a change. Until a model is connected (build step 4), every
message is answered "received".

## Examples

- Given an owner sends "Find me an allotment forum" to `scout`, they get it back at once as
  `delivered`, and the trail gains a `post` by `user:<id>` for `agent:scout/message/<id>`.
- Moments later, the conversation shows "received" from `agent:scout` below it, and the owner's
  message reads `answered`. The reply's receipt is caused by the owner's, at depth 1.
- Given a send is retried with the same `clientId`, it is the same message and nothing is said
  twice. A different body under a used `clientId` is refused.
- A blank message, or one over 4,000 characters, is refused, and nothing is stored.
- A member of another organisation can neither read nor send to `scout`, and is told it does not
  exist.

Source: `features/agents/stage2/docs/behavioural.md`, contract `docs/neon/expo-client.md` ("Chat").
