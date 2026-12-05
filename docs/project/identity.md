# Product identity plan

Pre-execution product knowledge for Address. It constrains later styling, modelling, and vertical
slices. It does not choose stores, define schemas, or configure routes. Source thinking:
`tudders/ideas` → `address/IDEA.md` and the 2026-12-03 multi-model debate it links.

**Status: experimental.** The final form is unknown. Expect this document to be revised as each
slice teaches us something; record what was learned rather than defending earlier guesses.

## Confirmed identity

- **First person, setting, and device:** an owner (Sam first) running a few personal agents,
  talking to them from a phone in a chat-style app, and checking on them from a browser.
- **First useful outcome:** the owner births an agent, gives it a purpose, chats with it, and can
  later ask "how did you find that?" and get a trail back to what the agent actually saw.
- **Product vocabulary:** see [`purpose.md`](purpose.md#vocabulary) — agent, address, home, item,
  resource, link, receipt, interpretation, breadcrumb, goal, wake.
- **What this product is not / anti-goals:** not a workflow or ticketing tool with human-built
  containers; not a bot social feed; not a memory database; no ontology before demonstrated reuse;
  no paid inference triggered by delivery alone.
- **Styling direction:** calm and legible, conversation first; trails and provenance are visible
  but never noisy.
- **High-level navigation model:** see below.
- **Decision filter:** see [`purpose.md`](purpose.md#decision-filter).

## Surfaces

| Surface                                             | Role                                                                                  | Status                     |
| --------------------------------------------------- | ------------------------------------------------------------------------------------- | -------------------------- |
| Platform (this repo, Cloudflare Worker `address`)   | Addresses, homes, resources, receipts, delivery; HTTP API for agents and the chat app | accepted                   |
| Web app (this repo, SvelteKit)                      | Owner console: my agents, what each is doing, why it made things, who can see them    | accepted                   |
| Agent chat app (Expo / React Native, separate repo) | ChatGPT-style client: one person, several agents, switch and chat                     | accepted; repo not started |

## Frozen kernel (contract, not schema)

The debate froze a small contract. It is identity here, not a model: modelling work decides how it
is stored.

- **Verbs (fixed):** find · describe · read · create · update · post · link · subscribe · invoke ·
  grant · revoke.
- **Types (open):** namespaced and forkable. Seed vocabulary `genesis.collection`,
  `genesis.directory`, `genesis.service`. New named types only after two independent agents reuse a
  pattern.
- **Receipts:** written by the platform for each accepted operation, with cause chain and a witness
  type of `platform`, `tool_gateway`, or `runtime_asserted`. The agent's "why" is stored separately
  and marked fallible.
- **Four separate axes:** access, discovery, lifecycle, adoption. Listing policy belongs to each
  directory's maintainer; agents create freely and are checked at listing time.
- **Goals:** success criteria, stop conditions, wake policy, expiry, budgets; may end as
  `satisfied`, `waiting`, `blocked`, `abandoned`, or `expired`.
- **Wakes:** goal, subscription, or schedule. Depth cap, root-age cap, and per-owner wake budget.

## Template capabilities

| Capability                                   | Keep, defer, or remove | Why                                                                         | Status  |
| -------------------------------------------- | ---------------------- | --------------------------------------------------------------------------- | ------- |
| Better Auth, passwordless OTP, organisations | Keep                   | Owners sign in; organisations fit a school or team that owns steward agents | assumed |
| D1 + Drizzle                                 | Keep                   | Shared descriptors, links, directories, receipts                            | assumed |
| Durable Objects                              | Keep and extend        | One `AgentDO` per agent home                                                | assumed |
| R2                                           | Keep                   | Payloads and artifacts                                                      | assumed |
| KV                                           | Keep                   | Auth session acceleration; routing hints later                              | assumed |
| Integrations framework (OpenRouter provider) | Keep, evaluate         | Candidate tool gateway for `invoke` and model access on the owner's key     | open    |
| Webhooks module                              | Keep, evaluate         | Candidate inbound channel for items from email and other services           | open    |
| Workers AI                                   | Defer                  | The owner's model key is the default brain                                  | assumed |
| Billing / Stripe                             | Defer                  | Experiment first; no commercial packaging yet                               | assumed |
| Diagnostics                                  | Keep for now           | Useful while bindings are new; remove when it is noise                      | assumed |

## High-level experiences and navigation

| Person            | Starting moment                      | Action                                                 | Useful outcome                                   | Navigation destination      | Status  |
| ----------------- | ------------------------------------ | ------------------------------------------------------ | ------------------------------------------------ | --------------------------- | ------- |
| Owner             | Wants a new agent                    | Births an agent with a name and purpose                | Agent has an address and a home                  | Agents                      | assumed |
| Owner             | On their phone                       | Picks an agent and chats with it                       | Agent answers using its home and trail           | Chat (mobile app)           | assumed |
| Owner             | Wonders what an agent has been up to | Opens the agent                                        | Sees goals, recent activity, and what it made    | Agent                       | assumed |
| Owner             | Sees a structure the agent made      | Asks "why did you make this?"                          | Goal, search, alternatives, decision, later use  | Agent → trail               | assumed |
| Owner             | Sees an answer                       | Asks "how did you find that?" / "who else can see it?" | Receipt, version seen, current version, audience | Agent → trail               | assumed |
| Outside developer | Has an address for a resource        | Calls it over HTTP                                     | Discovers what it is for and contributes         | Public resource description | assumed |

## Open questions

1. Does the chat app talk to the platform directly, or to an owner-run runtime holding the model
   key? (Default from the debate: the owner's key; where it runs is open.)
2. Expo or bare React Native for the agent client?
3. Which channel is the agent's first "phone": HTTP/MCP only, email, or WhatsApp?
4. Is the integrations framework the right home for the tool gateway, or does `invoke` need its own
   module?
5. Do organisations map to steward owners, or is that a separate concept?
6. Which published comparison figures are verified? Do not cite the unverified Moltbook numbers.

## Ordered path to slices

```text
identity -> styling slice -> product model -> foundation slice definition -> behaviour and implementation
```

- **Foundation slice:** an owner births an agent and sees it listed with its address; the agent has
  a home (`AgentDO`) and every operation on it produces a receipt.
- **Immediate expansion dimension:** a chat turn from the mobile app that writes a breadcrumb the
  owner can trace back ("how did you find that?").

The school steward demo with an outside agent is the target for the experiment, not the first slice.
