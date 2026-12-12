# Agents — stage 5 behaviour

## Vocabulary

| Term                   | Meaning                                                                                                         |
| ---------------------- | --------------------------------------------------------------------------------------------------------------- |
| **Agent's key**        | The connection (an OpenRouter key under Integrations) one agent thinks on. Chosen per agent by its owner.       |
| **Sealed key**         | The agent's key as its ledger holds it: still encrypted, opened only in the Worker for one call.                |
| **Stale reservation**  | A reservation asked for with settings older than the ledger's; it is never granted.                             |
| **Vouched-for sender** | Mail whose `From` address Cloudflare's own `Authentication-Results` says passed DMARC, aligned to that address. |
| **Admin**              | A member with the `admin` role: may birth, amend, and manage an agent's secrets and addresses.                  |

## Definitions of done

1. As an owner, I want to choose which key each agent thinks on, so that one agent's spending can
   sit on its own key.
2. As an owner, I want a lowered budget or a changed key to apply to the very next model call, even
   one already being prepared.
3. As an owner, I want mail to count as mine only when it really is, and a stranger's mail to an
   address I restricted to one sender to bounce, however its `From` is written.
4. As an admin, I want plain members to be able to talk to our agents without being able to change
   them or read their secrets.
5. As the platform, I want a model call, mail admission, and a redelivered message to cost no D1
   read and no stored bytes they do not need.

## Acceptance examples

- **Choose a key:** Given Sam's organisation has the OpenRouter connection "Personal", when Sam
  chooses it on Scout's thinking page, then Scout's settings show "Personal", the settings version
  rises by one, and Scout's next thought runs on it with no D1 read.
- **No key:** Given Scout has no key chosen, a thought is refused `no_key`, with no model called.
  Outside production it rehearses, as before.
- **Revoke:** Given Scout thinks on "Personal", when Sam revokes "Personal", then Scout's ledger
  drops its sealed key, and Scout's next thought is refused `no_key`. An agent on another key is
  untouched.
- **Rotate:** Given Scout thinks on "Personal", when Sam reconnects it with a new key, Scout's next
  thought uses the new key.
- **Zero budget mid-thought:** Given a thought has read Scout's settings at version 3 with a $1
  budget, when Sam saves a $0 budget (version 4) before it reserves, then the reservation is stale.
  The thought re-reads, is refused `budget_used`, and the model is never called.
- **Forged results:** Given mail whose top `Authentication-Results` names a server other than
  `mx.cloudflare.net`, it is not vouched for: it is content, and an `accept: 'sender'` address
  refuses it with "This address does not take mail from you."
- **Two senders:** Given mail with two `From` headers, or `From: a@x, b@y`, it is not vouched for,
  whatever the results header says.
- **One sender, vouched for:** Given an address that accepts only `ana@example.org`, mail from her
  that Cloudflare vouched for arrives. The same `From` without that vouching bounces.
- **Owner's mail:** Given Sam is a verified member of O, his vouched-for mail to Scout is an
  `instruction`, decided by one KV read of `org-member:O:sam@…`, with no roster read.
- **Membership change:** When Ana joins O, her key reads `1`. When she leaves, her next vouched-for
  mail is `content`.
- **Redelivery:** Given a message Scout already stored, the same message delivered again returns the
  first arrival with `duplicate: true`. Its attachments are not parsed and nothing is written to R2.
- **Member, not admin:** Given Ana is a `user` member of O, she can chat with Scout and read its
  inbox. Birthing, amending, rotating the hook, reading its secret's date, and issuing or revoking an
  address answer 403 `forbidden` ("Only an organisation admin can do that."). Her page shows no
  controls for them.
- **Mentions:** Given a body that names `agent:01m9dg51rbfpnpkgmptc3wxkxv` and `place:allotment-swap`,
  both are `mentions` edges.
- **Unborn place:** A well-formed place name nobody opened answers not found and leaves no tables.
- **Unborn rollup:** An organisation's thinking overview, opened before any agent thought, shows
  nothing and leaves no tables.
- **Chat unchanged:** Every stage 2–4 example still holds.

## Never

- A model call reads D1, or a plaintext key reaches a Durable Object, a log, or a response.
- A ledger uses a key its owner revoked once the revoke has reported success.
- A thought spends on a budget or key older than the ledger's.
- Mail with an unvouched-for `From` is an `instruction` or passes an `accept: 'sender'` address.
- A refused or duplicate message writes to R2.
- A `user` member changes an agent, reads its hook secret, or issues or revokes its addresses.
- Opening a place, a rollup, or a ledger that was never written creates a table.
