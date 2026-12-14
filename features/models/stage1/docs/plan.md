# Models stage 1 — the provider lists the models

**Status: accepted 2026-12-14 (Sam: decisions 1, 3, 5 as recommended; decision 2 reversed, free models may be in defaults). Building, with agents, to
[`contracts.md`](contracts.md).**

**Sam, 2026-12-14: every selectable model must be able to call tools and search the web; tools come
later; other providers and other services for the model will be added.** So the list an owner picks
from holds only models with both (98 of OpenRouter's 468 today; no free model qualifies), and
`chat.converse` carries tools and web search in its contract now. Details in `contracts.md`.

## Identity

| Field    | Value                                                                                                                                                                                                                                                            |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Feature  | `models`: which models an agent can think with, and how it chooses                                                                                                                                                                                               |
| Stage    | 1                                                                                                                                                                                                                                                                |
| Type     | Horizontal expansion of agents' thinking (built in agents stages 5–6 and the per-agent thinking slice of 2026-12-09). Its own folder because stages 10–12 of `features/agents` are already reserved, and because it changes the `integrations` contract as well. |
| Owner    | `thinking` (routing, selection, the owner's view). `integrations` owns the `ai.generate` contract it consumes.                                                                                                                                                   |
| Consumer | Every model call: chat turns (`plan`), replies, extraction (`extract`), and the recall evaluation script.                                                                                                                                                        |

## Why

Sam asked for a model selector that reads the provider's model list, as dokusan does. It was never
planned. Instead, `thinking/adapters/openrouter/catalogue.ts` hard-codes eight models, their prices
as of 2026-12-09, and the claim that every one supports tools, vision, reasoning, and structured
output. Default routes name models. Composition hard-codes the provider (`const provider =
'openrouter'`), and the thinking module's public types name the vendor. The result:

- Every new or retired model, and every price change, is a code change.
- The app cannot know which models really support tools or web search, which a turn that acts or
  searches needs.
- Switching to another AI provider means rewriting thinking, not connecting a different account.

Rule recorded in `AGENTS.md` (Sam, 2026-12-14): never hard-code what a provider publishes.

## User outcome

An owner connects any AI provider the app has a plug-in for, chooses it as an agent's key, and picks
that agent's models from the provider's own current list, showing price, tier, and what each model can
do. An agent with no key is impossible to miss. Switching provider is connecting another account.

## Scope

1. **The `ai.generate` contract belongs to the capability, not a vendor.** `integrations` defines two
   operations every provider declaring `ai.generate` must implement, with shared schemas:
   `chat.converse` (moved from the OpenRouter plug-in, unchanged) and `models.list` (new). The shared
   provider contract suite fails a provider that declares the capability without both.
2. **`models.list` loses nothing.** Each model comes in the app's terms, in full: identity (with the
   dated version behind an alias, retirement date, knowledge cut-off), limits, modalities, tools in
   detail, web search with its price, reasoning (including whether it is mandatory, the efforts it
   accepts, and its default), structured output, sampling parameters, every kind of price, moderation,
   and the provider's published benchmarks. The provider's original entry rides along unchanged, so
   the selector can show what the app does not yet model (models.md, "A model, in full"). The
   OpenRouter plug-in maps its own fields; no other code reads them.
3. **Calls follow what the list says.** A task's reasoning request is fitted to the model: `extract`
   asks for none, and a model whose reasoning is mandatory gets its lowest accepted effort. This
   replaces today's hard-coded "Muse refuses `none`, retry with `minimal`" in the OpenRouter plug-in.
   A task's answer cap never exceeds the model's largest answer.
4. **Thinking reads models from the agent's connection.** The catalogue port lists the models of a
   connection, cached for a few hours, and refreshed from the provider when stale or when the owner
   asks. The hard-coded catalogue, the `openrouter` adapter folder in thinking, and every vendor name
   in thinking's types and in composition are removed. Model calls go through the connection's
   `chat.converse`, whatever provider it is.
5. **Tasks state what they need; defaults follow a rule.** Each task kind declares the capabilities it
   needs (for example `plan` needs `structured-output`). The default route for a task is chosen from
   the connection's list by rule: models that have the capabilities (free ones included; see decision 2),
   are not retiring within 30 days, are economy-tier for everyday tasks and standard-or-better for
   `reason`, ordered by the provider's published quality evidence where it exists and then by price,
   with a second maker among the fallbacks. No model name appears in code.
6. **The model selector.** On the agent's Thinking page, each task shows its route and a picker over
   the provider's list: search by name or maker, grouped by tier, with badges for tools, web search,
   reasoning, vision, and free, and the price. The owner reorders or replaces models; a model the
   provider no longer lists is marked and skipped.
7. **No key is unmissable.** Until an agent has a key, its page shows a banner ("Scout can't think
   yet: choose a model key") linking to the Thinking page, and the Models and budget card carries a
   warning badge. Both disappear when a key is chosen.
8. **The recall evaluation runs on the provider's list.** `scripts/recall-eval.ts --model <id>`
   resolves the model from `models.list`; the `extraModels` back door is removed.

## Non-goals

- Using tools or web search in a turn. This stage makes the capabilities known; R2 and later stages
  use them.
- A second provider plug-in. Provider independence is proved with a test provider that implements
  the contract (E2E.md, scenario 6), not by shipping one.
- A maker allowlist or a price ceiling like dokusan's. Both are lists someone must keep current;
  the rule and the owner's choice replace them (decision 3).
- Per-organisation default routes. Defaults are a rule over the list; the owner overrides per agent.
- Changing budgets, the ledger, reservations, or streaming.

## Dependencies

- Today's route storage: an agent's routes are stored as model ids in its ledger (stage 5). Ids from
  the old catalogue stay valid while the provider still lists them (`anthropic/claude-haiku-5.5` is an
  OpenRouter id either way).
- Today's key choice: an agent's key is one `ai.generate` connection, sealed in its ledger.
- The provider contract suite (`integrations/application/provider-contract.test.ts`).

## Decisions

| #   | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                        | Status                     |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| 1   | **Where the cached list lives.** Recommendation: a new KV namespace, `MODELS_KV`, key `models:v1:<connectionId>`, about 6 hours. The Cache API is a no-op on `workers.dev`, where the app runs. Needs Sam's OK (a `wrangler.jsonc` binding).                                                                                                                                                                                                    | accepted (Sam, 2026-12-14) |
| 2   | **Free models in default routes.** Proposed: never in defaults. **Rejected by Sam (2026-12-14): free is fine.** A free model is in a default whenever the rule ranks it there, and always shows a "free" badge.                                                                                                                                                                                                                                 | decided (Sam, 2026-12-14)  |
| 3   | **Filtering the list.** Recommendation: keep text-in, text-out models only; no maker allowlist and no price ceiling. Tiers by input price (economy ≤ $1 per million tokens, standard ≤ $3, flagship above), as dokusan.                                                                                                                                                                                                                         | accepted (Sam, 2026-12-14) |
| 4   | **What a model call reads.** Recommendation: one cached-list read per thought (KV, at the edge), not per attempt. Stage 5's rule was "a model call reads no D1"; it still reads none.                                                                                                                                                                                                                                                           | proposed                   |
| 5   | **Quality in defaults.** The provider publishes benchmarks (OpenRouter: Artificial Analysis indexes, arena ranks), and the evaluation set measures extraction itself (Muse Ember 95–98% precision, Haiku 5.5 about 82%). Recommendation: defaults order by the provider's general index where present, then price; the evaluation script stays the way to choose `extract` on our own evidence. Our measured scores are not stored as defaults. | accepted (Sam, 2026-12-14) |

## Delivery plan (test first, smallest complete path)

1. **Contract.** In `integrations/domain`, the `ai.generate` operation contracts (`chat.converse`
   moved, `models.list` new) and their schemas. Failing test: the shared contract suite rejects a
   provider declaring `ai.generate` without `models.list`.
2. **OpenRouter's `models.list`.** Map OpenRouter's list to the shared shape. Tests on a recorded
   response: capabilities from `supported_parameters`, search from `pricing.web_search`, free from
   zero prices, non-text models dropped.
3. **Thinking domain.** `ModelProfile` loses `host` and takes the full shape (models.md);
   `TaskProfile` gains `needs`; `defaultRoute(models, task)` replaces `RoutingPolicy`. Pure tests in
   behaviour language (behavioural.md).
4. **Catalogue port and KV adapter.** `models(connection)` with cache and refresh; tests on a fake KV
   and a fake provider, including the provider being down with a stale list cached.
5. **Thinking without a vendor.** The gateway calls the connection's `chat.converse` through
   `integrations`; delete `thinking/adapters/openrouter/` and the vendor names in `server.ts` and
   composition. The existing thinking, turns, and extraction suites must pass unchanged in meaning.
6. **Selector and warnings.** Thinking page picker and badges; agent page banner and card badge.
7. **E2E** per `E2E.md`, then the browser on preview and production.
8. **Docs.** `budgeted-thinking.md` and `provider-execution.md` facts, the thinking README, the
   global model's storage table, and the agents NEXT.md row.

Proof before hand-off: `bun run check`, `bun run architecture:check`, `bun run lint`, unit and E2E,
and the selector exercised in a browser at phone and desktop widths.
