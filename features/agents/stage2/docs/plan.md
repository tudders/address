# Agents — stage 2 plan

| Field     | Value                                                                                                                         |
| --------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Feature   | `agents`                                                                                                                      |
| Stage     | `stage2` — chat round trip (build step 3 in [`docs/neon/expo-client.md`](../../../../docs/neon/expo-client.md))               |
| Owner     | `agents` bounded context (`src/lib/modules/agents/`)                                                                          |
| Type      | Vertical slice                                                                                                                |
| Decisions | [ADR 0004](../../../../docs/architecture/decisions/0004-agents-live-in-durable-objects-memory-is-a-graph-index.md) — accepted |

## Outcome

An owner sends their agent a message from the web console or the Expo app. The agent's home stores
it once, with a `post` receipt, and answers 202 straight away. The home then hands the message to
`Turns`, and the stage 2 placeholder answers "received". The reply is a second message, written by
`agent:<handle>`, with a receipt caused by the owner's. The owner's message moves `delivered →
answered`. Both clients see this by polling one change feed.

This proves the full round trip (deliver, receipt, answer, cause chain, catch-up) before any model is
involved.

## Scope

- `POST /api/agents/<handle>/messages { body, clientId }` → 202 `{ message, receipt }`. A retry with
  the same `clientId` returns the same message and receipt.
- `GET /api/agents/<handle>/messages?after=<cursor>&limit=` → `{ items, next }`, a change feed that
  is oldest-first. A status change gives the message a new place in the feed.
- The `Turns` port (`ports/turns.ts`) is the seam step 4 replaces. Stage 2 plugs in
  `adapters/placeholder/turns.ts`.
- `/app/agents/[handle]`: a Chat section that sends through an enhanced form action and polls the
  feed.

## Non-goals

The Queue, the consumer Worker, model calls, owner keys, budgets, WebSocket streaming, push
notifications, the account activity feed (Q3), and paging back through long histories (no `before=`
yet).

## Dependencies

None new. The home's SQLite gains a `message` table through migration 3, which each home applies to
itself the next time it wakes. The alarm and outbox from the amend slice now also carry turns.

## Delivery plan (test-first)

1. Domain: `domain/message.ts` (rules, statuses, `TurnOutcome`), with new errors `invalid_message`
   and `client_id_conflict`.
2. Application: `application/send-message.ts` against fake ports, and `openHome().messages`.
3. Adapters: `AgentStore.post / messages / turnFor / markThinking / settle`, the `turn` outbox item,
   `deliverOutbox`, and the placeholder `Turns`. Tested on Node SQLite in `agent-store.test.ts`.
4. Route `src/routes/api/agents/[handle]/messages/+server.ts`, the page action `send`, and
   `ui/agent-chat.svelte`.
5. E2E `tests/e2e/agent-chat.e2e.ts`, plus a manual run against a local Worker.

## How step 4 plugs in

Replace `placeholderTurns` in `AgentHome` with a `Turns` whose `begin` sends the turn to a Queue and
returns `null`. The home marks the message `thinking`. The consumer calls the model on the owner's
key, then calls `AgentHome.settle(messageId, outcome)` over RPC, which is already built and
idempotent. The endpoints, the feed, and the clients don't change.
