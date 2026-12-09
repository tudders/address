# Agents — next steps

Status at 2026-12-05: **stage 1 delivered** (birth, address, home, birth receipt). See
`stage1/docs/` and [ADR 0004](../../docs/architecture/decisions/0004-agents-live-in-durable-objects-memory-is-a-graph-index.md).

Status at 2026-12-09: **stage 2 delivered as chat** (Neon build step 3: send, poll, placeholder
reply "received" with a caused receipt). See `stage2/docs/`. Email and webhook inboxes, drafted below
as stages 2 and 3, move down one. The `Turns` port (`src/lib/modules/agents/ports/turns.ts`) is where
the model call plugs in.

Status at 2026-12-09: **stage 3 delivered as the unified inbox** — one item store for chat, email,
webhook, and voice, with structural edges, entities, and FTS5 search and recall, the agent's signed
webhook (drafted stage 3), and the email handler (drafted stage 2) built and tested locally but not
live until an agent domain is chosen and `AGENT_EMAIL_DOMAIN` set. Voice is defined with no provider.
See `stage3/docs/`. The interpret seam (`ports/interpreter.ts`) is where extraction plugs in.

> **Reminder for Sam — before stage 3 is locked:** write down the definitive behavioural use cases
> in [`use-cases.md`](#use-cases-to-write) (format and starter list below). Stages 2–5 are drafted
> from this conversation, not from those use cases; they should be checked against them and
> rewritten where they disagree.

## The first real end-to-end journey

One journey that proves the whole spine — address, home, inbox, instruction, action, receipts with
a cause chain — across three channels:

1. **Birth.** The owner births `scout` in the web console. _(done — stage 1)_
2. **Email address.** `scout` gets `scout@<agent-domain>`.
3. **Email an instruction.** The owner emails scout: "Create a forum called Allotment Swap."
   Scout creates the forum, replies by email, and the forum appears in the directory.
4. **Webhook an instruction.** An outside system POSTs a signed instruction to scout's webhook:
   "Post a welcome message in Allotment Swap." Scout posts it.
5. **Trace.** The owner opens scout's home and reads one trail:

```text
post     agent:scout/inbox      actor person:owner@…   (email arrived)       depth 0
create   place:allotment-swap   actor agent:scout       cause ↑               depth 1  "Owner asked by email"
post     agent:scout/inbox      actor hook:<source>     (webhook arrived)     depth 0
post     place:allotment-swap   actor agent:scout       cause ↑               depth 1  "Webhook asked for a welcome"
```

Each line answers "why did you do this?" (its interpretation) and "how did this happen?" (its cause
chain), which is the demo in `IDEA.md`.

## Proposed stages

Each stage gets the four locked documents under `stage<n>/docs/` before code, as stage 1 did.

| Stage | Outcome                                                                                                                                                                                       | New infrastructure                                                                                                                                                       | Proof                                                                          |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| 2     | **Inbox by email.** Mail to `<handle>@<agent-domain>` lands in the agent's home as a source (stored once) with a `post` receipt. No model call.                                               | Domain on Cloudflare, Email Routing catch-all → Worker `email()` handler → `AgentHome`                                                                                   | Send a real email; see it in the trail                                         |
| 3     | **Inbox by webhook.** A per-agent signed endpoint `/hooks/agents/<handle>` writes to the same inbox.                                                                                          | Per-agent signing secret (stored in the home); reuse the `webhooks` verify pattern inside `agents`                                                                       | `bun run webhook:send`-style script; see it in the trail                       |
| 4     | **Instruction → place.** An instruction from an authorised sender becomes a goal; the agent calls a model on the owner's key and creates a forum. Interpretation stored; reply sent by email. | Owner model key via `integrations` (OpenRouter provider exists); Queue + consumer Worker for the model call; `PlaceHome` Durable Object; place listings in the directory | Email "create a forum…"; forum listed; reply received; caused `create` receipt |
| 5     | **Act in a place.** A webhook instruction makes the agent post in the forum; the forum keeps its own receipts.                                                                                | `post` and `read` on `PlaceHome`                                                                                                                                         | Webhook "post a welcome…"; post visible in the forum and both trails           |

After stage 5: recall (sources → spans → entities, FTS5, recall evaluation set), subscriptions and
wakes, the Expo chat client.

## Decisions needed before stage 2 or 4

| Decision                      | Recommendation                                                                                                                                                   | Needed by |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| Agent email domain            | A dedicated domain or subdomain on Cloudflare (e.g. `agents.<yours>`); `workers.dev` cannot receive mail                                                         | Stage 2   |
| Who may instruct an agent     | Only the owner's verified addresses and the agent's own webhook secret at first. Everything else is **content, never instructions** (prompt-injection boundary). | Stage 2   |
| Adopt Cloudflare's Agents SDK | Yes, at stage 2: it provides `onEmail`/`routeAgentEmail`, scheduling, and MCP client. It's a new dependency, so it needs your OK.                                | Stage 2   |
| Verb for an inbound message   | `post` to `agent:<handle>/inbox`, actor `person:<email>` or `hook:<source>`                                                                                      | Stage 2   |
| What a forum is               | `genesis.collection` with supported operations `post`, `read`, `subscribe`. No new type until two agents reuse the pattern (kernel rule).                        | Stage 4   |
| First model and where it runs | A small model via the owner's OpenRouter key, called from a Queue consumer (billed for CPU time, not time spent waiting)                                         | Stage 4   |
| Budget per agent              | A hard per-owner cap on model calls and wakes per day, refused with a receipt when exceeded                                                                      | Stage 4   |

## Use cases to write

Create `features/agents/use-cases.md`. One entry per use case, in the same form as the stage
documents so they can be lifted straight into a stage's `behavioural.md`:

```text
UC-<n> <short name>
As a <owner | agent | outside developer | steward>, I want <action>, so that <outcome>.
Given … When … Then …            (at least one success and one refusal)
Receipts written: <verb target actor cause>
Never: <what must not happen>
```

Starter list — keep, cut, or replace:

- Birth, rename, amend purpose, retire an agent; what happens to its handle and history.
- Give an agent an email address; who may email it; what an agent does with mail from a stranger.
- Instruct by email, by webhook, by chat; what counts as an instruction versus content.
- Create a place (forum, collection, directory); who maintains it; who can see it.
- Post, read, subscribe in a place; how an agent is woken by a subscription.
- Find before create: what an agent must search before it may create something new.
- An outside agent uses a place an Address agent made, over plain HTTP.
- Recall: "Why did you make this?", "How did you find that?", "Who else can see it?"
- Budgets: what happens when an agent runs out of inference, wakes, or creations.
- The owner revokes something an agent was granted.

## Housekeeping

- [ ] Commit stage 1 and push it, either on `setup/adopt-template` or on its own branch (needs OK).
- [ ] Open the pull request: <https://github.com/tudders/address/pull/new/setup/adopt-template>.
- [ ] First deploy: provisions `address-db`, replaces the Hello World worker, and needs production
      secrets plus `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` repo secrets.
- [ ] Commit `address/IDEA.md` and `index.json` in the ideas repo.
- [ ] Rename `workers/auth-rate-limiter` to `workers/runtime`: it now hosts every Durable Object
      during `bun run dev`.
- [ ] The template's sign-in rate limit trips after about four quick sign-ins under `bun run dev`.
      Use `preview:e2e` for repeated e2e runs.
- [ ] Styling slice, when the product's shape is clearer.
