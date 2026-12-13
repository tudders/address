---
fact: agents/actions
owner: agents
---

# Agents: actions and approvals

## Fact

A member asks their agent to do something — in chat, by mail from their own verified address, or
through a webhook an admin gave an outside system with `instruction` trust: create a forum, or post
in one. The turn may
propose one action. The agent's home records it before anything happens, with a permanent action
id and the hash of what was agreed, so a retry, a redelivery, or a lost acknowledgement never makes
a second forum or post, while a second request the member really meant gets its own id and
happens. Whoever asked is checked again just before the action runs: a member by their membership,
a mail sender by whether the address is still a member's verified address, and a hook by whether it
was revoked.

An action whose root is not an instruction is refused. A webhook's turn is always tainted, reads only
the delivery, and may ask only for the tools and places its hook's scope names; anything outside the
scope is refused, never sent for approval. A turn that read someone else's words
(mail from a stranger, or a reply such a turn wrote) is tainted, and its actions are bounded: a
tainted forum, or a tainted post to a place the agent never acted on, waits for an admin. So does
any public forum. The waiting action is an approval, shown on the agent's page under "Waiting for
approval" to every member; only an admin may grant or revoke it, once. A grant runs the action; a
revoke refuses it. An approval reaches every member's open page as it is made, and leaves it as it
is decided, without a reload (stage 8). Each says who asked: a member, the address a mail came from,
or who a webhook was given to.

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
- Given Sam and Ana both have Scout's page open when Ana asks for a public forum, the approval
  appears on both pages at once: with Grant and Revoke for Sam, without them for Ana. When Sam
  grants it, it leaves both pages, and the follow-up reply arrives in both chats.
- Given the request came by mail from `ana@example.com`, the approval says it was asked by
  `ana@example.com`; given it came through the hook given to "Zapier: allotment form", it says so.
- Given Ana was removed before the grant, the action is refused: "The person who asked is no longer
  a member of this organisation."
- Given an admin births an agent with a `clientId` and retries after a lost response, the retry
  returns the same agent; the same key with another name is a conflict.
- Given Sam mails Scout's owner address "Create a forum called Allotment Swap", Scout creates it
  once, however often the mail is redelivered, and the reply appears in chat, headed "Answering
  your email".
- Given the Zapier hook may only `post` in Allotment Swap, it posts the welcome there; asking to
  create a forum is refused: "That is outside what this webhook may ask for."
- Given a hook's request waits for an admin and the hook is revoked before the grant, the action is
  refused: "The webhook that asked for this was revoked."
- Given Ana mailed a request that waits, and she is removed before the grant, it is refused as if
  she had asked in chat.

Source: `features/agents/stage6/docs/behavioural.md`, `features/agents/stage7/docs/behavioural.md`,
`features/agents/stage8/docs/behavioural.md`, ADR 0005 (rules 5b and 5c), contract
`docs/neon/expo-client.md` ("Agents").
