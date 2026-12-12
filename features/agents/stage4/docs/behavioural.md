# Agents — stage 4 behaviour

## Vocabulary

| Term             | Meaning                                                                                           |
| ---------------- | ------------------------------------------------------------------------------------------------- |
| **Owner**        | The organisation an agent belongs to, recorded in its home at birth. Its members may instruct it. |
| **Born by**      | The user who birthed it (`user:<id>`). Recorded, never changed.                                   |
| **Jurisdiction** | Where the home's data lives. Fixed when the home is created. `none` for every agent today.        |
| **Adoption**     | A home born before stage 4 learning its owner from the directory, once, with a `grant` receipt.   |
| **Unborn**       | A Durable Object reached by a name that was never born. It stores nothing.                        |

## Definitions of done

1. As an owner, I want my agent's home to know it is mine, so that the home, not a shared database,
   decides who may read it or instruct it.
2. As an owner, I want chat, the inbox, the trail, my webhook secret, and my agent's addresses to
   work exactly as before, with no D1 read on the way.
3. As the platform, I want a probe at an id that was never born to store nothing.
4. As an owner, I want to be told plainly when I have reached five agents.

## Acceptance examples

- **Birth records the owner:** Given Sam (organisation O) births Scout, Scout's home records owner O,
  born by `user:sam`, jurisdiction none, in the same transaction as the `create` receipt.
- **Mismatch:** Given Scout belongs to O, a member of organisation P asking for Scout's profile,
  messages, inbox, an item, trail, addresses, or hook secret gets 404 `not_found`. Sending, amending,
  rotating, issuing, and revoking get the same 404 and write nothing.
- **Unborn:** A well-formed id that was never born answers 404 for every owner read, 404 for a
  webhook, and leaves no tables behind.
- **Adoption:** Given a home born before stage 4 with no owner, the first call that needs the owner
  reads the listing once, records owner O with a `grant` receipt on `agent:<id>/owner` by
  `platform:directory`, and answers. Later calls read no listing. Adopting twice writes nothing.
- **Owner's mail:** Given mail from a member of O with `dmarc=pass`, the item is an `instruction`, and
  the member addresses came from the organisation's KV key, not D1. Mail without that verdict is
  `content` and reads no member addresses at all.
- **Membership change:** Given a member joins or leaves O, O's member-address key is rewritten.
- **Cap:** Given O has five agents, birthing a sixth is 403 `agent_limit` with "An organisation can
  have at most 5 agents for now." Nothing is listed, routed, or born. Another organisation is
  unaffected.
- **Chat unchanged:** Every stage 2 and 3 example still holds.

## Never

- An owner-scoped read or write answers for an organisation other than the home's owner.
- A home that was never born creates a table, a row, or an alarm.
- Adoption overwrites an owner the home already has.
- A chat send, poll, inbox read, webhook, or email reads D1 (adoption of a pre-stage-4 home aside).
