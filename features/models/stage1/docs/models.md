# Models stage 1 — model diff

Global model: [`docs/project/model.md`](../../../../docs/project/model.md). Thinking's records (the
agent's ledger, settings, and key) are not yet in its entity table; this stage adds the model list to
its storage table and leaves the entity graph unchanged.

## Concepts

| Concept         | Meaning                                                                           | Owner                                                      | Lifecycle                                                               | Source of truth                                 |
| --------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------- |
| Model list      | The models one connection's provider offers, in the app's terms                   | `integrations` produces it; `thinking` caches and reads it | Fetched on demand; cached about 6 hours; refreshed when stale or asked  | The provider. The cache is a copy, never edited |
| Model           | One entry, in full (below): nothing the provider says is dropped                  | the provider                                               | As the provider lists it; may carry a retirement date                   | The provider                                    |
| Capability      | What a model can do, each with its detail (below)                                 | `thinking` (vocabulary); the provider says which apply     | Vocabulary in the domain; grows when a provider describes something new | Domain                                          |
| Tier            | economy, standard, flagship, derived from input price                             | `thinking`                                                 | Derived, never stored                                                   | Domain rule                                     |
| Task needs      | The capabilities a task kind requires                                             | `thinking`                                                 | Code (task kinds are code today)                                        | Domain                                          |
| Default route   | The route the rule proposes for a task from a model list                          | `thinking`                                                 | Derived on read, never stored                                           | Domain rule                                     |
| Route (changed) | Still an ordered list of model ids per task, stored only when the owner overrides | `thinking`                                                 | Unchanged                                                               | Agent's `ThinkingLedger`                        |

### A model, in full

Sam, 2026-12-14: "we're dropping a lot of details here." The first draft kept five capabilities and
four prices. OpenRouter alone describes each of its 468 models with 22 fields, 13 kinds of price, and
27 parameters, and several of the dropped ones decide how a call must be made (reasoning that cannot
be turned off) or whether a route is about to break (a retirement date). So a model in the list has
two parts:

1. **The app's terms**, structured, for everything routing, budgets, and the selector use. Each
   provider plug-in maps its own fields to these; a field the provider does not give is absent, never
   guessed.

   | Group      | Fields                                                                                                                                                                                                                 |
   | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | Identity   | id (as the provider serves it), version id when the id is an alias (`meta/muse-ember` → `meta/muse-ember-20261109`), name, maker, description, released, retires (date, if announced), knowledge cut-off, open weights |
   | Limits     | context window, largest answer, per-request limits                                                                                                                                                                     |
   | Modalities | in: text, image, audio, video, file; out: text, image, audio                                                                                                                                                           |
   | Tools      | supported; can be forced (`tool_choice`); several at once (parallel); strict schemas                                                                                                                                   |
   | Web search | supported; options; price per search                                                                                                                                                                                   |
   | Reasoning  | supported; mandatory (cannot be turned off); efforts it accepts; its default effort; whether reasoning text can be returned                                                                                            |
   | Structure  | structured outputs (schema); JSON response format                                                                                                                                                                      |
   | Sampling   | which of temperature, top-p, top-k, min-p, seed, penalties, stop, log-probabilities it accepts                                                                                                                         |
   | Prices     | per million tokens: input, output, cached input, cache write (and 1-hour cache write), internal reasoning, audio in and out, image in and out; per request; per search. Free when every price is zero                  |
   | Safety     | moderated by the provider                                                                                                                                                                                              |
   | Evidence   | the provider's published benchmarks (for OpenRouter: Artificial Analysis indexes and arena ranks), labelled with their source                                                                                          |

2. **The provider's original entry**, kept as it came (`source`), so the selector can show anything
   the app does not yet model, and nothing is lost when the app's terms lag the provider. Product
   logic never reads `source`.

No entity is added to the tenancy graph. The model list is provider data, scoped to one connection,
which is already organisation-owned; it carries no owner data.

## Relationships

- Agent → model key (connection): unchanged, 0..1, sealed in the agent's ledger.
- Connection → model list: 1:1 while cached; the list is a copy of what the provider says.
- Route → model: by id only. A route may name a model the list no longer has; routing skips it and the
  owner sees it marked. Nothing cascades.

## Storage

| Data       | Store                                      | Why                                                                                 | Retention / erasure                                              | Status                      |
| ---------- | ------------------------------------------ | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------- | --------------------------- |
| Model list | KV `MODELS_KV`, `models:v1:<connectionId>` | Read at the edge once per thought; no D1 on a model call; shared by agents on a key | Expires in about 6 hours; deleted when the connection is revoked | needs Sam (plan decision 1) |

The global model's storage table gains this row once decision 1 is accepted. No D1 table, no Durable
Object change, no home migration.

## Access

The list is read by thinking on behalf of the organisation that owns the connection. It contains no
credentials and nothing the owner wrote. Fetching it uses the connection's credentials inside
`integrations`, as `chat.converse` does.

## Domain and contract types

| Type                                                                                                                             | Path                                                         | Change                                                                                                       |
| -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `ai.generate` operation contracts                                                                                                | `src/lib/modules/integrations/domain/ai-generate.ts` (new)   | `chat.converse` schemas moved from `adapters/providers/openrouter/operations.ts`; `models.list` added        |
| `ModelProfile` and its groups (`ModelTools`, `ModelSearch`, `ModelReasoning`, `ModelModalities`, `ModelPrices`, `ModelEvidence`) | `src/lib/modules/thinking/domain/model.ts`                   | `host` removed; replaced by the full shape above, plus `source` (opaque)                                     |
| `ModelTier`, `tierOf`                                                                                                            | `src/lib/modules/thinking/domain/model.ts`                   | New, derived from input price                                                                                |
| `TaskProfile.needs`                                                                                                              | `src/lib/modules/thinking/domain/task.ts`                    | New: capabilities a task requires                                                                            |
| `defaultRoute(models, task)`                                                                                                     | `src/lib/modules/thinking/domain/routing.ts`                 | Replaces `RoutingPolicy` and the catalogue's `recommended()`                                                 |
| `checkSettings`                                                                                                                  | `src/lib/modules/thinking/domain/routing.ts`                 | Validates against the listed models and the task's needs                                                     |
| `ModelCatalogue` port                                                                                                            | `src/lib/modules/thinking/ports/model-catalogue.ts`          | `models(connection) → Promise<ModelList>` with `listedAt`; `pricedOn`, `list`, `find`, `recommended` removed |
| `OpenRouterConnections`, `createOpenRouterCatalogue`, `createOpenRouterGateway`                                                  | `src/lib/modules/thinking/server.ts`, `adapters/openrouter/` | Removed. Thinking's gateway calls the connection's `chat.converse` through `integrations`                    |

Invariant tests in behaviour language: `domain/model.test.ts` (tier, free), `domain/routing.test.ts`
(default route rule, needs, a dropped model skipped), and the shared provider contract suite.
