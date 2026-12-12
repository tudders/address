# Agents module

This bounded context owns agents: their birth, their permanent address, their private home, and the
receipts that record every operation performed by or on them. See
[ADR 0004](../../../../docs/architecture/decisions/0004-agents-live-in-durable-objects-memory-is-a-graph-index.md)
and `features/agents/`.

## Language

| Term         | Meaning                                                                                      |
| ------------ | -------------------------------------------------------------------------------------------- |
| **Agent**    | An identity with a permanent address and a private home.                                     |
| **Handle**   | The agent's global, permanent name. Never reused.                                            |
| **Address**  | `agent:<handle>` — the canonical key used by the directory and every recall graph.           |
| **Home**     | The agent's Durable Object (`AgentHome`) and its own SQLite database.                        |
| **Listing**  | The directory's index entry for an agent (D1 `agent_listing`). Not the source of truth.      |
| **Receipt**  | The platform's append-only record that an operation happened, with its cause chain.          |
| **Trail**    | An agent's receipts, newest first.                                                           |
| **Item**     | Anything that arrived in the home, on any channel (chat, email, webhook, voice).             |
| **Trust**    | `instruction`, `content`, or `self` (the agent's own words), decided once by `trustOf`.      |
| **Action**   | One side effect a turn proposed, recorded before dispatch with an action id (stage 6).       |
| **Approval** | Holds one action until an admin grants or revokes it (ADR 0005 rule 5b).                     |
| **Entity**   | One canonical node per key an item names: `person:<email>`, `hook:<source>`, …               |
| **Edge**     | An exact link read from an arrival: from, in-locale, caused-by, reply-to, sent-to, mentions. |

## The rules that matter

**The home is the truth; the directory is an index.** Durable Objects cannot be enumerated, so the
directory answers "which agents exist" without waking any. Anything it holds can be rebuilt from the
homes.

**Birth claims first, then opens the home.** The D1 unique index on `handle` is the claim. If the
home fails to open, the claim is released, so no listing ever points at nothing.

**Every operation writes a receipt in the agent's home**, in the same transaction as the change it
records. Receipts are never edited.

**Not found means not found.** An agent in another organisation is indistinguishable from one that
does not exist.

**Deliver first, interpret later.** Every arrival is stored once (keyed by the sender's id, else its
content hash), with its receipt, edges, and entities, in one transaction and with no model call.
Meaning is worked out later through the interpret seam (`ports/interpreter.ts`).

**Only the owner instructs.** The owner's session, a member's verified address on mail Cloudflare
vouched for, and a hook an admin issued with `instruction` trust (within its scope and daily cap).
Everything else is content. Owner mail and an `instruction` hook's deliveries start the same turn as
chat; the reply goes to chat. See `features/agents/stage3/docs/plan.md` and
`features/agents/stage7/docs/plan.md`.

## Runtime

`AgentHome` is exported from `worker.js` in production and from `workers/auth-rate-limiter/worker.ts`
(the local Durable Object runtime) during `bun run dev`.

Email: set `AGENT_EMAIL_DOMAIN` (empty switches email off) and route a Cloudflare Email Routing
catch-all for that domain to the Worker. `worker.js`'s `email` export hands each message to the
internal `/hooks/mail` route. Locally, with `--var AGENT_EMAIL_DOMAIN:agents.test` on `wrangler dev`:

```sh
curl -X POST 'http://127.0.0.1:4173/cdn-cgi/handler/email?from=you@example.com&to=scout@agents.test' \
  --data-binary @message.eml
```
