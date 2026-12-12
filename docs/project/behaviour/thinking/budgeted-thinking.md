---
fact: thinking/budgeted-thinking
owner: thinking
---

# Budgeted thinking

## Fact

Every model call is for an agent. It runs on the owner's own key, is routed to the model that agent
uses for the task, is checked against that agent's daily budget before it starts, and is recorded
with what it actually cost in that agent's ledger. Each agent owns its own models and budget; a new
agent starts on the recommended models and $1.00 a day. When there is no key or no budget left,
nothing is spent and the reason is recorded. The owner sees every agent's spending in one overview.

A chat turn thinks through the turns Queue (agents stage 6): the consumer calls the model outside any
Durable Object, on the agent's sealed key, routed by the `plan` task, which starts with Claude Haiku
5.5. Outside production, an agent with no key is answered by the fake model, a scripted planner that
proposes actions in the same shape a real model must. Every thought reports what it wrote to the
agent's ledger, so each completed action can be metered without writing telemetry anywhere.

## Examples

- Given no model key is connected, when an agent is asked to think, it is refused with "No model key
  is connected" and no model is called.
- Given $0.003 of an agent's $1.00 daily budget is left and the first model's worst case is $0.005,
  a cheaper fallback in the task's route answers instead; if none fits, it is refused with "This
  agent's daily model budget is used."
- Given one agent has spent its budget, another agent in the same organisation keeps thinking on its
  own budget.
- Given two calls for the same agent race for the last of its budget, at most one of them is
  admitted.
- Given the first model is down, the next model in the route answers, and both attempts appear in
  the agent's usage.
- Given the owner chose Sonnet for Scout's chat replies, Scout uses Sonnet with the recommended
  models behind it as fallbacks, and every other agent keeps the recommendation.
- Given a budget of $0, every thought for that agent is refused until the owner raises it.
- Given three agents with budgets of $1, $1, and $3, the overview shows $5.00 a day as the owner's
  whole exposure, and what each agent spent today.
- Given the AI Gateway's guardrails block a prompt, the thought is refused with "The safety screen
  blocked this" and no other model is tried.
- Given Sam's message is queued, when Sam saves a $0 budget before the consumer reserves, the
  thought re-reads its settings and is refused `budget_used`: no model is called, no action is
  written, and the message settles `refused` with the budget's reason.
- Given Scout thinks on "Personal" in production and its own `plan` route is the recommendation, a
  turn's model call is Claude Haiku 5.5 through OpenRouter on that sealed key, and the cost OpenRouter
  reports is what the owner paid.
- Given Scout has no key outside production and Sam sends "Create a forum called Allotment Swap",
  the fake model proposes `create_forum` with the title Allotment Swap; "What can you do?" gets a
  labelled rehearsal reply that never acts.
- Given a thought that tried two models, its meter adds up the ledger rows every reservation and
  settlement wrote, and gives the ledger's size after the last.

## Contract anchors

- Product vocabulary: `src/lib/modules/thinking/domain/` (`agent.ts`, `task.ts`, `routing.ts`,
  `budget.ts`, `prompt.ts`)
- External capabilities: `src/lib/modules/thinking/ports/`
- Behaviour: `src/lib/modules/thinking/application/think.ts`; the turns consumer,
  `src/lib/composition/turns.ts`
- Proof: `domain/routing.test.ts`, `domain/prompt.test.ts`,
  `adapters/cloudflare/ledger-store.test.ts`, `adapters/cloudflare/rollup-store.test.ts`,
  `adapters/in-memory/thinking-flow.test.ts`, `adapters/in-memory/planner.test.ts`,
  `adapters/openrouter/model-gateway.test.ts`, `src/lib/composition/turns.test.ts`,
  `tests/e2e/thinking.e2e.ts`
