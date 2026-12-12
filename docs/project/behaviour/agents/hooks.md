---
fact: agents/hooks
owner: agents
---

# Agents: webhooks

## Fact

An agent's admin gives a webhook to one outside system at a time, as they give out mail addresses.
Each hook records who it was given to, has its own URL and secret, and is taken back on its own.
A hook is `content` unless the admin opts it into `instruction` trust, and then only within a
scope fixed when it is issued: the tools it may ask for (`post`, `create_forum`), the places it may
post in, and how many turns it may start a day (20 unless set, at most 100). The secret is shown
once, in the answer that issued the hook, and never again. Deliveries are signed as Standard
Webhooks v1, and anything replayed, stale, badly signed, or sent to a revoked hook stores nothing.

## Examples

- Given an admin issues a hook to "Contact form", the answer carries its URL
  `/hooks/agents/<agentId>/<hookId>` and its `whsec_…` secret; the trail shows
  `grant agent:<id>/hook/<hookId>` by the admin. The hook list never shows the secret.
- Given an `instruction` hook with no tools, or `post` with no places, or a place the organisation
  does not have, nothing is issued (400 `invalid_hook`).
- Given a delivery whose `webhook-timestamp` is six minutes old, it is refused (401
  `stale_signature`). The identical delivery sent twice is one item; the same `webhook-id` with a
  different body is refused (409 `conflict`).
- Given the hook has started its 20 turns today, the next delivery is stored, answered 202, and
  starts nothing: "This webhook has started its 20 turns for today."
- Given an admin revokes a hook, deliveries to it are refused (410), its earlier items stay, and
  the agent's other hooks keep working.
- A member sees every hook; only an admin issues or revokes one.
- The webhook from before stage 7 keeps working at its old URL, as `content` only. Rotating it is
  retired: issue a new hook, move the sender, then revoke the old one.

Source: `features/agents/stage7/docs/behavioural.md`, contract `docs/neon/expo-client.md`
("Webhooks").
