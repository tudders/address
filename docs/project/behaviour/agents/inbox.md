---
fact: agents/inbox
owner: agents
---

# Agents: inbox

## Fact

Everything that reaches an agent — its owner's chat, email to an address it issued
(`<local part>@<agent domain>`), signed deliveries to a hook it issued, and (once a provider exists)
voice transcripts — arrives as an item in one inbox in the agent's home. An item is stored once, with a `post` receipt by its sender and the
exact links its arrival carries: who sent it, the thread it belongs to, who else it was sent to, what
it replies to, and the addresses it names. Nothing thinks about it on arrival. Only the owner's
session, a member's verified address on mail Cloudflare vouched for, and a hook an admin issued with
`instruction` trust make an item an instruction; everything else is content, which the agent may read
but never obey. An instruction that arrived by mail or webhook starts a turn, as a chat message does
(see `actions.md`). An item's trust is fixed when it is first stored: the same message arriving again,
by another address or replayed, adds at most its delivery path, and never upgrades trust or starts a
second turn. The owner searches every channel at once and recalls by following the links: everything
from a person, the thread an item came from, and what it caused.

## Examples

- Given `scout` received a chat message, a delivery to its "Zapier" hook, and an email, its inbox
  lists all three, newest first; searching "allotment" finds those that say it, with the words marked.
- Given Carol replied to the owner's email, opening the owner's email shows Carol's reply, and both
  sit in one thread.
- Given the owner's chat message was answered, opening it shows the reply and the agent's receipt.
- Mail from the owner's address that passed DMARC is an instruction; the same From without that
  verdict, or mail from anyone else, is content.
- A delivery to a `content` hook is stored as content by `hook:<hookId>`, and never acts. Sending it
  again (same `webhook-id`, same body) is the same item; the same id with another body is a
  conflict; a wrong signature, a timestamp more than five minutes off, or a revoked hook is refused,
  and nothing is stored.
- Given the same email reaches Scout through its owner address and a list address, the item has two
  delivery paths and the trust of whichever arrived first; the second copy starts nothing.
- Mail to an address no agent holds is rejected, and nothing is stored.

Source: `features/agents/stage3/docs/behavioural.md`, `features/agents/stage7/docs/behavioural.md`,
contract `docs/neon/expo-client.md` ("Inbox", "Webhooks").
