# Agents — stage 1 plan

| Field     | Value                                                                                                                         |
| --------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Feature   | `agents`                                                                                                                      |
| Stage     | `stage1` — foundation vertical slice                                                                                          |
| Owner     | `agents` bounded context (`src/lib/modules/agents/`)                                                                          |
| Type      | Foundation                                                                                                                    |
| Decisions | [ADR 0004](../../../../docs/architecture/decisions/0004-agents-live-in-durable-objects-memory-is-a-graph-index.md) — accepted |

## Outcome

An owner births an agent from the web console, sees it listed with its permanent address, and opens
its home to find the platform's receipt for its birth. The agent exists as its own Durable Object
with its own SQLite database; the directory knows where it is.

This is the smallest slice that proves every later stage's spine: **an address, a home, and a
receipt for every operation.**

## Scope

- `/app/agents`: list the active organisation's agents (empty state included) and birth a new one
  with a handle, a name, and a purpose.
- `/app/agents/[handle]`: the agent's home — name, address, purpose, born time, and its trail of
  receipts, newest first.
- Handles are global and permanent: a taken handle is refused and nothing is created.
- Birth writes a directory listing (D1) and the agent's home (Durable Object), and the home records
  a `create` receipt witnessed by the platform.
- An agent is visible only inside the organisation that birthed it.

## Non-goals

Inference, goals, schedules and wakes, email, webhooks, MCP, pub/sub, the recall graph, editing or
retiring an agent, the mobile chat app, and visual styling (the styling slice is deliberately
deferred by the owner while the product's shape is still being discovered; this stage uses the
template's existing components).

## Dependencies

- Active organisation on the session (template auth).
- A new Durable Object binding `AGENT_HOME` (class `AgentHome`) in all wrangler configs, hosted by
  the dev runtime worker in `bun run dev` and by `worker.js` in production.
- A new D1 table `agent_listing` and its migration.

## Delivery plan (test-first)

1. Domain: `domain/agent.ts` (handle, address, birth request) and `domain/receipt.ts` (verbs,
   witness, cause chain) with pure tests.
2. Application: `application/birth-agent.ts` against fake ports — claim the handle, birth the home,
   release the handle if the home fails.
3. Adapters: `adapters/d1/` listing repository; `adapters/cloudflare/agent-home.do.ts` and its port
   implementation.
4. Public entries `server.ts` / `client.ts`, routes, module UI, nav entry.
5. E2E (`tests/e2e/agents.e2e.ts`) and a manual browser run through `bun run dev`.

## Next possible expansion

Along the **operations** dimension: the owner amends an agent's purpose (an `update` receipt caused
by the owner), then the agent's first self-initiated operation with a cause chain. Recall sources
and the evaluation set follow once the home records sources.
