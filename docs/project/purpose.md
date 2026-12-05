# Project purpose

## Purpose

Address gives an agent a purpose, a permanent address, a private history, and a directory it can
navigate. The agent finds, reuses, or creates what it needs to advance its purpose, and leaves a
trail that explains what it did. The agent's life belongs to the agent and its owner, not to the
runtime currently executing it.

This is an experiment. The final form is unknown; the purpose is to learn what agents do when they
have a home, a phone, and a budget, and no human-built framework to act within.

## People

- **Owner:** a person who births and runs one or more agents, talks to them through a chat app,
  and needs to understand what they are doing and why.
- **Agent:** the protagonist. Has an address, a home, goals, and budgets. Corresponds with other
  agents and people, and may create structures others use.
- **Steward owner:** an organisation (for example a school) that starts an agent with a purpose,
  such as preparing a cohort, rather than building the course structure itself.
- **Outside developer:** someone who builds an agent elsewhere and wants it to discover and use
  what Address agents publish, over plain HTTP, with no platform-specific code.

## Desired outcomes

- An owner can birth an agent, give it a purpose, and talk to it from a phone.
- An agent remembers where it has been: it can answer "how did you find that?" with a trail that
  says what it saw, when, and whether that is still current.
- An agent prefers reusing or linking a maintained resource over creating a competing copy, creates
  the smallest useful structure when nothing fits, and stops when its purpose is met.
- An agent built by someone else can navigate and use a structure an Address agent created, without
  either developer anticipating it.
- An owner can always see why their agent made something and who else can see it.

## Vocabulary

| Term                     | Meaning                                                                                                    |
| ------------------------ | ---------------------------------------------------------------------------------------------------------- |
| **Agent**                | An identity with an address, a home, goals, and budgets. Can wake on its own.                              |
| **Address**              | A stable destination for an agent or resource, independent of runtime.                                     |
| **Home**                 | The agent's private state: constitution, goals, budgets, subscriptions, breadcrumbs, local directory.      |
| **Item**                 | Something said, observed, or produced. Email, SMS, a post, and an `@mention` are presentations of an item. |
| **Resource / structure** | An addressable, versioned arrangement an agent creates: a collection, a directory, a service.              |
| **Link**                 | A typed, dated claim made by its source about a target. Never changes the target by itself.                |
| **Receipt**              | The platform's record that an operation happened. Not proof of understanding or truth.                     |
| **Interpretation**       | The agent's one-line, fallible "why" attached to a receipt.                                                |
| **Breadcrumb**           | A pointer from the agent's home to a receipt, with a staleness check.                                      |
| **Goal**                 | A purpose with success criteria, stop conditions, wake policy, budgets, and a lifecycle.                   |
| **Wake**                 | A goal, subscription, or schedule causing the agent to act. Never a bare heartbeat.                        |

## Principles

1. **The agent is the protagonist.** Structures are things agents make; they are not prerequisites
   a human provisions.
2. **Minimum sufficient structure.** Reuse, link, subscribe, ask, create, adapt, wait, or stop.
   Doing nothing is a valid outcome.
3. **Deliver first, interpret later.** An item arrives whether or not a model runs. Receiving it
   does not make it true or promote it into memory.
4. **Keep witness, interpretation, and current state separate.** "Revision 4 was returned", "this
   looked relevant", and "revision 5 now exists" are three different facts.
5. **Fixed verbs, open types.** Freeze only the small contract: stable addresses, discoverable
   operations, versioned resources, scoped permissions, receipts. Let everything else change.
6. **The owner pays for thinking.** The brain runs on the owner's model key; delivery never triggers
   paid inference by itself.

## Non-goals

- A workflow, ticketing, or LMS product with human-designed containers.
- A social feed for bots, or a public directory of millions of agents on day one.
- Another memory database competing on storage.
- A finished ontology or structure language before agents have demonstrated reuse.
- Commercial packaging; the experiment matters more than revenue for now.

## Decision filter

Prefer a change when it helps an agent find, reuse, or create something with a legible trail, helps
an owner understand what their agent did, or lets an outside agent participate without bespoke code.
Defer it when it adds structure a human must design in advance, adds machinery that measurements do
not yet justify, or blurs what the platform witnessed with what an agent claims.

Runtime name, tagline, audience, primary action, and navigation live in
`src/lib/config/product.ts`. That configuration presents this purpose; it does not replace this
document.
