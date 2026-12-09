---
fact: agents/inbox
owner: agents
---

# Agents: inbox

## Fact

Everything that reaches an agent — its owner's chat, email to `<handle>@<agent domain>`, signed
deliveries to its own webhook, and (once a provider exists) voice transcripts — arrives as an item
in one inbox in the agent's home. An item is stored once, with a `post` receipt by its sender and the
exact links its arrival carries: who sent it, the thread it belongs to, who else it was sent to, what
it replies to, and the addresses it names. Nothing thinks about it on arrival. Only the owner's
session, the owner's verified address on mail the receiving server vouched for, and the agent's own
webhook secret make an item an instruction; everything else is content, which the agent may read but
never obey. The owner searches every channel at once and recalls by following the links: everything
from a person, the thread an item came from, and what it caused.

## Examples

- Given `scout` received a chat message, a webhook from `hook:zapier`, and an email, its inbox lists
  all three, newest first; searching "allotment" finds those that say it, with the words marked.
- Given Carol replied to the owner's email, opening the owner's email shows Carol's reply, and both
  sit in one thread.
- Given the owner's chat message was answered, opening it shows the reply and the agent's receipt.
- Mail from the owner's address that passed DMARC is an instruction; the same From without that
  verdict, or mail from anyone else, is content.
- A webhook signed with the agent's secret is an instruction by `hook:<source>`; sending it again is
  the same item; a wrong signature is refused and nothing is stored.
- Mail to an address no agent holds is rejected, and nothing is stored.

Source: `features/agents/stage3/docs/behavioural.md`, contract `docs/neon/expo-client.md` ("Inbox").
