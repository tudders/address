# Agents module

This bounded context owns agents: their birth, their permanent address, their private home, and the
receipts that record every operation performed by or on them. See
[ADR 0004](../../../../docs/architecture/decisions/0004-agents-live-in-durable-objects-memory-is-a-graph-index.md)
and `features/agents/`.

## Language

| Term        | Meaning                                                                                 |
| ----------- | --------------------------------------------------------------------------------------- |
| **Agent**   | An identity with a permanent address and a private home.                                |
| **Handle**  | The agent's global, permanent name. Never reused.                                       |
| **Address** | `agent:<handle>` — the canonical key used by the directory and every recall graph.      |
| **Home**    | The agent's Durable Object (`AgentHome`) and its own SQLite database.                   |
| **Listing** | The directory's index entry for an agent (D1 `agent_listing`). Not the source of truth. |
| **Receipt** | The platform's append-only record that an operation happened, with its cause chain.     |
| **Trail**   | An agent's receipts, newest first.                                                      |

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

## Runtime

`AgentHome` is exported from `worker.js` in production and from `workers/auth-rate-limiter/worker.ts`
(the local Durable Object runtime) during `bun run dev`.
