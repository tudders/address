---
fact: agents/actions
owner: agents
---

# Agents: actions and approvals

## Fact

A member asks their agent, in chat, to do something: create a forum, or post in one. The turn may
propose one action. The agent's home records it before anything happens, with a permanent action
id and the hash of what was agreed, so a retry, a redelivery, or a lost acknowledgement never makes
a second forum or post, while a second request the member really meant gets its own id and
happens. The member who asked is checked again just before the action runs.

An action whose root is not a member's message is refused. A turn that read someone else's words
(mail from a stranger, or a reply such a turn wrote) is tainted, and its actions are bounded: a
tainted forum, or a tainted post to a place the agent never acted on, waits for an admin. So does
any public forum. The waiting action is an approval, shown on the agent's page under "Waiting for
approval" to every member; only an admin may grant or revoke it, once. A grant runs the action; a
revoke refuses it.

Every action leaves a receipt in the agent's trail carrying its action id, and the place's own
receipt carries the same id, so either side leads to the other.

## Examples

- Given Sam sends "Create a forum called Allotment Swap", Scout replies naming the forum's
  `place:<id>`. The trail shows `create place:<id>` by `agent:<scout>`, caused by Sam's message,
  with action id A; the forum's receipts show the same A.
- Given the same request is redelivered after the forum was made, there is still one forum, one
  receipt, and one completed action.
- Given Sam sends `Post "Welcome!" in Allotment Swap` twice, as two messages, there are two posts
  and two action ids.
- Given a model answer proposes two actions, none runs: "One action per message for now."
- Given a stranger's email arrived since Sam's last message, "Create a forum called Seed Library"
  waits for an admin ("new destination"), and no forum exists yet.
- Given Ana, a member, asks for a public forum, it waits ("public"). Ana sees it but has no Grant or
  Revoke; her request to decide is refused. An admin grants it: the trail reads instruction, then
  `grant`, then `create`, and Scout posts a follow-up reply.
- Given Ana was removed before the grant, the action is refused: "The person who asked is no longer
  a member of this organisation."
- Given an admin births an agent with a `clientId` and retries after a lost response, the retry
  returns the same agent; the same key with another name is a conflict.

Source: `features/agents/stage6/docs/behavioural.md`, ADR 0005 (rule 5b), contract
`docs/neon/expo-client.md` ("Agents").
