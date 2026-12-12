# Agents — next steps

## Status

| Date       | Delivered                                                                                                                                                                                                                                                                                                                                                                                        |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 2026-12-05 | **Stage 1:** birth, address, home, birth receipt. `stage1/docs/`, [ADR 0004](../../docs/architecture/decisions/0004-agents-live-in-durable-objects-memory-is-a-graph-index.md).                                                                                                                                                                                                                  |
| 2026-12-09 | **Stage 2 as chat:** send, poll, placeholder reply with a caused receipt. The `Turns` port (`ports/turns.ts`) is where the model call plugs in. `stage2/docs/`.                                                                                                                                                                                                                                  |
| 2026-12-09 | **Stage 3 as the unified inbox:** one item store for chat, email, webhook, and voice; edges, entities, FTS5 search and recall; the signed webhook; the email handler. Voice has no provider. The interpret seam (`ports/interpreter.ts`) is where extraction plugs in. `stage3/docs/`.                                                                                                           |
| 2026-12-09 | **Per-agent thinking:** model routes, daily budgets in micro-USD, usage per agent and per organisation (`thinking` module).                                                                                                                                                                                                                                                                      |
| 2026-12-09 | **[ADR 0007](../../docs/architecture/decisions/0007-identity-is-an-id-addresses-are-issued-by-the-agent.md):** an agent is an id (`agent:<id>`), not a handle. Mail reaches it only at addresses it issued (`<prefix>.<80 random bits>@agents.i-me.live`), routed through KV, each revocable. Birth issues one to the owner.                                                                     |
| 2026-12-09 | **[Architecture review](../../docs/architecture/review-2026-12-09-scale-and-expansion.md)** against 10M users and 150M agents. Re-checked after ADR 0007: findings 1–12 are all still open; the handle pointer it asked for is no longer needed.                                                                                                                                                 |
| 2026-12-10 | **Stage 4, the home owns itself:** owner, born-by, and jurisdiction in the home (migration 6); the home refuses another organisation; no directory read on chat, inbox, trail, hook, addresses, or mail; member addresses in `AUTH_KV`; one `durableObject()` for every stub; unborn homes and ledgers store nothing; 5 agents per organisation; logs and traces sampled at 0.1. `stage4/docs/`. |

The stage documents for stages 1–3 are locked records and still say `<handle>`; read them through
ADR 0007 (URLs and addresses use the id).

## What the review changes in this plan

The drafted stages 4 and 5 (instruction → place, act in a place) were next. The review says two
things that move work ahead of them:

1. **Every agent path reads D1 today** (`scale.md` rule 10 is recorded as broken), because the home
   does not know its own organisation. Stage 4 adds Queue consumers and stage 5 adds a second channel
   acting in places: both add callers to that path. Fix ownership first, while few homes exist and the
   backfill is one loop.
2. **Things that are free to reserve now and close to impossible later**: rows per arrival (lazy
   migrations re-bill every home that wakes), jurisdiction (fixed when an object is created), and the
   runtime Worker split (cheaper before sockets and data).

So the order is a short foundation stage, then the product stages, with the scale work slotted in
where it is first needed rather than all at the end.

## Execution order

Each stage gets the four locked documents under `stage<n>/docs/` before code, as stages 1–3 did.

| #   | Stage                                 | Outcome                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Review         | Needs a decision?                                                       |
| --- | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ----------------------------------------------------------------------- |
| 4   | **Foundation: the home owns itself**  | Birth writes `organization_id`, `born_by`, and `jurisdiction` (default none) into the home with its receipt; a one-off backfill from D1 for existing homes. Owner-scoped RPCs pass the caller's organisation and the home refuses a mismatch. Remove `findInOrganisation`/`findById` from chat, inbox, trail, hook, addresses, and email; owner addresses for the email trust rule live in the home, pushed on membership change. One function derives every Durable Object stub from `(id, jurisdiction)`. "Never born stores nothing" for `AgentHome` and `ThinkingLedger`. The 5-per-account cap with `LIMIT 6`. `head_sampling_rate` set. | 1, 2, 6, 9, 12 | No                                                                      |
| 5   | **Row diet, measured**                | Re-measure rows per arrival (stage 3 method), then cut: item id as the redelivery key, chat turns by watermark instead of outbox insert + delete, entities touched only on first sight, no entity upsert for locales. Target: chat from 14 rows to about 7.                                                                                                                                                                                                                                                                                                                                                                                   | 4              | Only for folding the arrival receipt into the item (changes `model.md`) |
| 6   | **Runtime Worker split**              | `workers/auth-rate-limiter` becomes `workers/runtime` and hosts the object classes, queue consumers, and email handler in production too; the app binds by `script_name`. A UI deploy no longer restarts every home.                                                                                                                                                                                                                                                                                                                                                                                                                          | 11             | Yes: deploy config change                                               |
| 7   | **Instruction → place** (was stage 4) | An instruction from the owner (chat or mail to the owner's issued address) becomes a turn: a Queue named by shard (`hash(agentId) % n`, `n = 1`, batch ≤ 6) calls the model on the owner's key within the agent's thinking budget, the agent creates a forum, and replies. Replaces the placeholder reply.                                                                                                                                                                                                                                                                                                                                    | 7              | First model; reply by chat only, or by email too (see below)            |
| 8   | **Live chat**                         | `GET /api/agents/<id>/live`: a hibernating WebSocket to the home that pushes tokens and settled messages. Polling becomes the fallback. Needed before the Expo app has real users; the app already expects it.                                                                                                                                                                                                                                                                                                                                                                                                                                | 8              | No                                                                      |
| 9   | **Act in a place** (was stage 5)      | A webhook instruction makes the agent post in the forum; both trails show it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | —              | No                                                                      |
| 10  | **Meters**                            | Counters at the seams in Workers Analytics Engine: rows per arrival, reads and cache hits per address at `World`, fan-out width per publish, home size on wake. Each `scale.md` ceiling names the number that triggers its way out.                                                                                                                                                                                                                                                                                                                                                                                                           | 12             | No                                                                      |
| 11  | **Subscriptions and wakes**           | Subscriptions as version bumps ([ADR 0008](../../docs/architecture/decisions/0008-subscriptions-deliver-a-version-not-a-copy.md)), wake policy, sealed place pages, the `World` port's plain adapter. No transition alarms for sleep/wake.                                                                                                                                                                                                                                                                                                                                                                                                    | 3, 5, 7        | Yes: accept ADR 0008                                                    |
| 12  | **Receipt archive**                   | Stream receipts to Basin Pipelines through the home's outbox.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | 10             | Yes: erasure approach first                                             |
| 13  | **Organisation shards**               | Organisation-scoped objects (`ThinkingRollup`, the planned organisation object) named by shard, or usage moved to Analytics Engine. Before the first organisation with thousands of agents.                                                                                                                                                                                                                                                                                                                                                                                                                                                   | 6              | No (recommendation: shards)                                             |

Stage 4 is built (2026-12-10); `head_sampling_rate` is 0.1 for logs and traces, and D1 migration
`0012` is applied remotely (2026-12-12). Stage 5 is next. Before it: remove lazy adoption
(`ownerOf` in `createAgentHomes`) once the production agent's home has answered as owned (after the
next deploy).

## The first real end-to-end journey

Unchanged in intent; rewritten for ADR 0007. It completes at stage 9.

1. **Birth.** The owner births Scout in the web console. It gets an id and one issued address for
   the owner. _(done)_
2. **Email address.** The owner keeps Scout's issued address as a contact. _(done; real mail
   received in production 2026-12-09)_
3. **Email an instruction.** The owner emails Scout: "Create a forum called Allotment Swap." Scout
   creates the forum and replies. _(stage 7)_
4. **Webhook an instruction.** An outside system POSTs a signed instruction to
   `/hooks/agents/<id>`: "Post a welcome message in Allotment Swap." Scout posts it. _(stage 9)_
5. **Trace.** The owner opens Scout's home and reads one trail:

```text
post     agent:<id>/inbox       actor person:owner@…   via <owner address>    depth 0
create   place:allotment-swap   actor agent:<id>        cause ↑               depth 1  "Owner asked by email"
post     agent:<id>/inbox       actor hook:<source>                           depth 0
post     place:allotment-swap   actor agent:<id>        cause ↑               depth 1  "Webhook asked for a welcome"
```

## Decisions

| Decision                                   | Status / recommendation                                                                                                                                                                                                        | Needed by                                |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------- |
| Agent email domain                         | **Decided:** `agents.i-me.live` (`AGENT_EMAIL_DOMAIN`).                                                                                                                                                                        | —                                        |
| Who may instruct an agent                  | **Decided** ([ADR 0005](../../docs/architecture/decisions/0005-prompt-injection-defence.md)): the owner's session, the owner's verified address on authenticated mail, the agent's signed webhook. Everything else is content. | —                                        |
| Verb for an inbound message                | **Decided:** `post` to `agent:<id>/inbox`.                                                                                                                                                                                     | —                                        |
| Adopt Cloudflare's Agents SDK              | **Not adopted.** Email, alarms, and the inbox were built without it. Recommendation: stay without unless MCP client support is needed.                                                                                         | Stage 7                                  |
| Budget per agent                           | **Built** as thinking budgets. Wakes and creations per day are still uncapped.                                                                                                                                                 | Stage 7                                  |
| First model and where it runs              | A small model through the owner's OpenRouter key, called from the turns Queue consumer, never inside a Durable Object.                                                                                                         | Stage 7                                  |
| Reply by email                             | Cloudflare Email Service is transactional and has one account-wide reputation. Recommendation: reply in chat in stage 7; send mail only to the owner, with a per-agent daily send budget.                                      | Stage 7                                  |
| What a forum is                            | `genesis.collection` with `post`, `read`, `subscribe`. No new type until two agents reuse the pattern.                                                                                                                         | Stage 7                                  |
| Fold the arrival receipt into the item     | Recommendation: yes; receipts for arrivals become a view. Saves 2–3 rows per arrival. Changes `model.md` (Item has Receipt).                                                                                                   | Stage 5                                  |
| Subscriptions deliver versions (ADR 0008)  | Recommendation: accept.                                                                                                                                                                                                        | Stage 11                                 |
| Erasure                                    | Recommendation: per-agent encryption key in the archive, deleted on retirement; decide before the first byte is archived. "Retiring an agent" is still `assumed` in `model.md`.                                                | Stage 12                                 |
| Mail sent to a just-issued address         | KV can take up to 60 s to show a new route and caches misses, so such mail can bounce. Recommendation: accept for now; the owner's address is rarely mailed in its first minute.                                               | Stage 7                                  |
| How a request learns a home's jurisdiction | Every home is `none` today, and URLs carry only the id. Recommendation: put the jurisdiction in the id (a prefix) when the first non-default jurisdiction is offered.                                                          | Before any EU agent                      |
| Agent cap: per organisation or per person  | **Built per organisation** (the index exists). "5 per account, account is an email" reads as per person; a personal organisation makes them the same for now.                                                                  | Before shared organisations birth agents |
| Matching for connections                   | `behaviour-examples.md` says vector similarity; ADR 0006 removed vectors. Recommendation: topic-graph match first, vectors only as a measured exception.                                                                       | Before connections                       |

## Use cases to write

> **Reminder for Sam:** stages 4–13 are still drafted from conversation and the review, not from
> written use cases. Write `features/agents/use-cases.md` before stage 7 is locked, and rewrite any
> stage that disagrees.

One entry per use case, in the form of the stage documents so it can be lifted into `behavioural.md`:

```text
UC-<n> <short name>
As a <owner | agent | outside developer | steward>, I want <action>, so that <outcome>.
Given … When … Then …            (at least one success and one refusal)
Receipts written: <verb target actor cause>
Never: <what must not happen>
```

Starter list — keep, cut, or replace:

- Birth, rename, amend purpose, retire an agent; what happens to its id, addresses, and history.
- Issue an address; who it was given to; what the agent does with mail from a stranger; revoke one.
- Instruct by email, by webhook, by chat; what counts as an instruction versus content.
- Create a place (forum, collection, directory); who maintains it; who can see it.
- Post, read, subscribe in a place; how an agent is woken by a subscription.
- Find before create: what an agent must search before it may create something new.
- An outside agent uses a place an Address agent made, over plain HTTP.
- Recall: "Why did you make this?", "How did you find that?", "Who else can see it?"
- Budgets: what happens when an agent runs out of inference, wakes, or creations.
- The owner revokes something an agent was granted.

## Housekeeping

- [x] First deploy (production holds one re-born agent, per ADR 0007).
- [ ] Push `feature/agents-and-places` (2 commits ahead of origin) and open a pull request to `main`
      (needs OK).
- [ ] `wrangler.jsonc` still comments that agents receive at `<handle>@AGENT_EMAIL_DOMAIN`; update it
      to issued addresses (config file, needs OK).
- [x] Email Routing for `agents.i-me.live` reaches the Worker: a real mail to an issued address
      arrived in production (2026-12-09).
- [ ] The Expo app (`agentapp`) is migrated to ids locally and uncommitted; commit it there.
- [ ] Commit `address/IDEA.md` and `index.json` in the ideas repo.
- [ ] The template's sign-in rate limit trips after about four quick sign-ins under `bun run dev`.
      Use `preview:e2e` for repeated e2e runs.
- [ ] Styling slice, when the product's shape is clearer.
