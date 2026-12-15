# Models stage 1 — build contracts

Written 2026-12-14 by the coordinating session before the builders started. These are the seams
between workstreams. A builder that needs one changed says so in its report; it does not change a
seam another workstream consumes on its own.

## Sam's rulings (2026-12-14)

1. Plan decisions 1, 3, and 5 accepted as recommended (KV `MODELS_KV`; text models, no allowlist or
   ceiling, tiers by input price; defaults by the provider's general quality index, then price).
   Decision 2 reversed: **free models are fine, in defaults too.**
2. **Every selectable model must be able to call tools and search the web.** A model without both
   is not in the list an owner picks from and never in a default. Tools themselves come later
   (R2 and after); this stage makes the capability a hard requirement and puts it in the contract.
3. **Other providers will be added.** Nothing in `thinking` or composition may name a vendor.
4. **Other services for the model will be added** (for example a search or tool service that is its
   own connection). Keep capabilities a vocabulary that can grow; do not assume the model provider
   is the only thing a turn talks to.
5. Clear to deploy when the stage is proven.

## What OpenRouter's list says (fetched 2026-12-14, 468 models)

- 380 serve `/api/v1/chat/completions`; 88 `:batch` ids serve only `/api/v1/batches` and cannot
  converse. **A model that cannot converse is not listed by `models.list`.**
- Tools: `supported_parameters` has `tools` (412). Forced: `tool_choice`. Parallel:
  `parallel_tool_calls`. Strict: `strict_tool_schemas`.
- Web search: `pricing.web_search` (USD per search, e.g. `"0.01"`) on 176; `web_search_options` in
  `supported_parameters` on 17. Either means native search. OpenRouter's Exa plug-in also works on
  any model, but its price is not in the list, so it does not count.
- Tools **and** native search **and** chat: 98 models, 10 makers. **No free model qualifies**
  (`meta/muse-ember-1.1:free` has no search; `deepseek/deepseek-v4.1-flash` has none either). The
  paid `meta/muse-ember` and `anthropic/claude-haiku-5.5` qualify.
- `reasoning`: `{ mandatory, default_enabled?, supported_efforts?, default_effort?,
supports_max_tokens? }`. Efforts seen: `none minimal low medium high xhigh max`. Gemini 3.8 Flash
  is mandatory with only `high medium low`; Muse Ember mandatory with `minimal`…`max`.
- Prices (USD per token as strings): `prompt completion input_cache_read input_cache_write
input_cache_write_1h internal_reasoning audio input_audio_cache audio_output image image_output
web_search`, and `overrides: [{ min_prompt_tokens, prompt, completion, input_cache_read, … }]`
  (long-context prices).
- Identity: `id`, `canonical_slug` (the dated version), `alias_target: { slug, name }` on `~…-latest`
  aliases, `name` ("Anthropic: Claude Haiku 5.5"), `created` (unix), `description`,
  `knowledge_cutoff`, `expiration_date` (retirement), `is_open_weight`, `hugging_face_id`.
- Limits: `context_length`, `top_provider.max_completion_tokens`, `top_provider.is_moderated`,
  `per_request_limits`.
- Evidence: `benchmarks.artificial_analysis.{ intelligence_index (general), coding_index,
agentic_index, … }`, `benchmarks.design_arena[] { arena, category, elo, win_rate, rank }`.
- The recorded list is at
  `C:\Users\sam\AppData\Local\Temp\claude\673dc01e34256b1c\a17c00e9-6db2-4954-a605-219349f7ab71\scratchpad\or\models.json`
  (public endpoint, no key). Fixtures are trimmed copies of real entries, never invented ones.

## Seam 1 — the `ai.generate` contract (owner: workstream A, `integrations`)

`src/lib/modules/integrations/domain/ai-generate.ts` defines both operations with `defineOperation`
and exports their TypeScript shapes. A provider declaring `ai.generate` puts **these exact
definitions** in its manifest; `validateProviderContract` fails a provider that declares the
capability without both, or with schemas other than these.

### `models.list`

Input: `{}` (an empty object; `additionalProperties: false`). Output: `{ models: ListedModel[] }`,
every model the provider can **converse** with. The provider does not apply the app's selection
rule; thinking does.

```ts
type Effort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
type ListedModel = {
	id: string; // as the provider serves it
	version?: string; // the dated id behind an alias or slug
	name: string; // without the maker prefix ("Claude Haiku 5.5")
	maker: string; // "anthropic"
	description?: string;
	released?: string; // ISO date
	retires?: string; // ISO date, when announced
	knowledgeCutoff?: string; // ISO date or as given
	openWeights?: boolean;
	limits: { contextWindow: number; maxOutputTokens?: number; perRequest?: Record<string, number> };
	modalities: { input: string[]; output: string[] }; // text image audio video file
	tools: { supported: boolean; forced?: boolean; parallel?: boolean; strict?: boolean };
	search: { supported: boolean; options?: boolean };
	reasoning: {
		supported: boolean;
		mandatory?: boolean;
		efforts?: Effort[];
		defaultEffort?: Effort;
		returnsText?: boolean;
	};
	structure: { schema: boolean; json: boolean };
	sampling: string[]; // temperature top_p top_k min_p seed frequency_penalty presence_penalty repetition_penalty stop logprobs …
	prices: {
		// USD per million tokens unless named otherwise; absent = not given
		input: number;
		output: number;
		cachedInput?: number;
		cacheWrite?: number;
		cacheWrite1h?: number;
		reasoning?: number;
		audioIn?: number;
		audioOut?: number;
		imageIn?: number;
		imageOut?: number;
		perRequestUsd?: number;
		perSearchUsd?: number;
		longContext?: {
			aboveInputTokens: number;
			input: number;
			output: number;
			cachedInput?: number;
			cacheWrite?: number;
		};
	};
	moderated?: boolean;
	evidence: {
		source: string;
		name: string;
		value: number;
		rank?: number;
		category?: string;
		general?: boolean;
	}[];
	source: unknown; // the provider's original entry, unchanged
};
```

`evidence[].general` is true on the one figure a provider publishes as overall quality (OpenRouter:
Artificial Analysis `intelligence_index`). Nulls in the provider's data are omitted, not zeroed.

### `chat.converse` (moved from the OpenRouter plug-in, extended)

Everything it takes and returns today, unchanged, plus:

- `reasoning` accepts `xhigh` and `max` as well.
- Input `tools?: { name: string; description?: string; parameters: object }[]` (parameters is a
  JSON Schema), `toolChoice?: 'auto' | 'none' | 'required' | { name: string }`, and
  `webSearch?: { maxResults?: integer }` (search offered; recall R2 changed its meaning to "the
  model decides whether to search and how often", sent by OpenRouter as the `openrouter:web_search`
  server tool rather than the `web` plug-in, which searched before every answer).
- Output `toolCalls?: { id: string; name: string; arguments: string }[]`,
  `citations?: { url: string; title?: string }[]`, and `usage.searches?: integer`.

Nothing in the app sends `tools` or `webSearch` yet except the live proof (below). Tool-result
messages (a `tool` role) are R2's change to this contract, with `webSearch`'s new meaning
(`features/agents/recall/docs/r2-contracts.md`, seam 1).

The hard-coded retry ("Muse refuses `none`, ask again with `minimal`") is removed from the OpenRouter
plug-in: thinking now asks for an effort the model accepts (seam 2).

### Exports from `integrations/server.ts`

- `providersWith(capability: IntegrationCapabilityId, settings?: AppSettingReader): readonly string[]`
  — provider ids declaring a capability (test providers included only when enabled, below).
- `providerOfSealed(sealed: string): string | null` — the provider id inside a sealed connection,
  read without opening the credential.
- Types `ListedModel`, `ModelsListOutput`, `ConverseInput`, `ConverseOutput`, and `Effort`.

### Test model providers (E2E only)

Two code providers, `test-models-a` and `test-models-b`, implement `ai.generate` with fixed lists of
real-shaped entries (A: includes a Sonnet-like and a Haiku-like model from two makers, one model
without structured output, one image-only model that `models.list` still returns so thinking's
filter is proven, and one free model; B: a different list). `chat.converse` answers
deterministically, naming the model that answered. The API key steers them, so E2E needs no global
state: a key containing `drop:<model-id>` omits that model from the list; `fail-list` makes
`models.list` fail as `unavailable`. They are loadable, connectable, and shown in the integrations
catalogue **only when `APP_ENV` is `test`**; in every other environment they do not exist.

## Seam 2 — thinking (owner: workstream B, `src/lib/modules/thinking/**` except `ui/`)

### Domain

- `ModelProfile` loses `host`; gains `provider: string` and the full shape of `ListedModel` in
  thinking's own terms: `pricing: ModelPricing` stays (micro-USD per million tokens, used by
  `costOf`), `otherPrices` holds the rest (`perSearch`, `perRequest` in micro-USD each), and
  `contextWindow` and `maxOutputTokens` stay top-level (`maxOutputTokens` falls back to the context
  window when the provider gives none). `source` rides along, opaque.
- `ModelCapability = 'tools' | 'search' | 'vision' | 'reasoning' | 'structured-output'`;
  `capabilitiesOf(model)`; `tierOf(model): 'economy' | 'standard' | 'flagship'` (input ≤ $1 per
  million, ≤ $3, above); `isFree(model)` (every price zero); `isSelectable(model)` (text in and out,
  tools, and search).
- `ReasoningEffort` gains `xhigh` and `max`. `fitReasoning(asked, model)`: nothing asked → nothing
  sent; the model does not reason → nothing sent; the model accepts what was asked → that; otherwise
  the lowest accepted effort at or above what was asked, else the highest it accepts; efforts not
  published → what was asked.
- `TaskProfile.needs: readonly ModelCapability[]` (`plan`: `structured-output`; the rest none
  beyond the list's own rule).
- `defaultRoute(models, task, now)` replaces `RoutingPolicy` and `recommended()`: selectable, has
  the task's needs, not retiring within 30 days, not an alias of another listed model;
  economy tier for every task but `reason` (standard or flagship); ordered by the general evidence
  figure (highest first, models without one after), then input price; up to three, with a second
  maker among the fallbacks when the list has one.
- `checkSettings(settings, list, task needs)`: a model must be in the list, selectable, and have
  the task's needs. Problems in the owner's words: `"<id>" is not offered by this provider.`,
  `This model can't answer in the structure plan needs.` (one phrase per capability).
- Refusal `models_unlisted`: "The model provider's list could not be read just now.", retryable.

### Ports

```ts
interface ModelList {
	provider: string;
	listedAt: Date;
	stale: boolean;
	models: readonly ModelProfile[];
}
interface ModelCatalogue {
	models(request: {
		organizationId: string;
		connectionId: string;
		/** The sealed connection, or how to get it (the settings page seals on demand). */
		sealed: string | (() => Promise<string | null>);
		refresh?: boolean;
		signal?: AbortSignal;
	}): Promise<ModelList | null>; // null: not readable and nothing cached
	forget(connectionId: string): Promise<void>; // a revoked connection
}
```

`ModelGateway` loses `host`. The cache holds only selectable models.

### Adapters

- `adapters/connection/` (vendor-neutral): the gateway and the list mapper over this wiring
  interface, which composition supplies (it replaces `OpenRouterConnections`):

```ts
export interface ModelConnections {
	converse(input: {
		organizationId;
		sealed;
		model;
		messages;
		maxTokens;
		reasoning?;
		requestId;
		trace: { agent; task; cause? };
		price: { inputUsdPerToken; outputUsdPerToken };
		signal?;
		onPartial?;
	}): Promise<{ ok: true; value: unknown } | { ok: false; error: { code; message; retryable } }>;
	listModels(input: {
		organizationId: string;
		sealed: string;
		signal?: AbortSignal;
	}): Promise<
		| { ok: true; value: unknown; provider: string }
		| { ok: false; error: { code; message; retryable } }
	>;
}
```

- `adapters/cloudflare/model-catalogue.ts`: KV `models:v1:<connectionId>`, `{ provider, listedAt,
models }`, fresh for 6 hours, kept 7 days as the stale fallback (`expirationTtl`); refresh when
  stale or asked; a failed fetch with a cached copy returns it with `stale: true`.
- `adapters/in-memory/`: a catalogue over a Map, and the rehearsal list (outside production, an
  agent with no key rehearses on a fixed list; it keeps today's ids, e.g. `anthropic/claude-haiku-5.5`,
  so existing E2E stays meaningful).
- `adapters/openrouter/` is deleted by the coordinator once nothing imports it.

### Application

- `think` reads the agent's key; with a key, one catalogue read per thought; null → `models_unlisted`
  with no model called. Chain: the owner's route filtered to listed models, else `defaultRoute`.
  `reasoning: fitReasoning(task.reasoning, model)`. Ledger rows keep their `host` column, filled
  from `model.provider`.
- `viewSettings` adds `list: { provider, listedAt, stale, models } | null` (null: no key, or not
  readable) and per route `default: ModelId[]`, `overridden`, and `unlisted: ModelId[]` (chosen
  models the list does not offer). `pricedOn` goes. `refreshModels(scope)` re-reads the list.
- `changeSettings` checks against the list and needs; a route equal to the default is stored as none.

### `server.ts`

`createThinking(env, wiring)` with `wiring.connections: ModelConnections` and `env.MODELS_KV`;
`createInMemoryThinking(options)` keeps its shape with `connections?: ModelConnections` and
`models?: ModelProfile[]` (a fixed list for tests and the evaluation script, replacing
`extraModels`). Exports `ModelConnections`, `ModelList`, `ModelCapability`, `tierOf`,
`capabilitiesOf`, `isFree`. No vendor name anywhere in the module.

## Seam 3 — composition, routes, UI, config, scripts (owner: workstream C)

- `src/lib/composition/thinking.ts`: no `provider` constant. Keys are active connections whose
  provider declares `ai.generate` (`providersWith`). `connections.converse` and
  `connections.listModels` run `chat.converse` and `models.list` through `executeSealed`;
  `listModels` reports `providerOfSealed(sealed)`. `rekeyAgents` also `forget`s a revoked
  connection's list.
- `wrangler.jsonc` and `wrangler.local.jsonc`: `{ "binding": "MODELS_KV" }`; regenerate types as the
  repo does (`bun run check` runs `wrangler types --check`).
- The agent's Thinking page: per task its route ("default" when not chosen), and a picker over the
  list (search by name or maker; grouped economy, standard, flagship; badges tools, search,
  reasoning / always reasons, vision, free; price in and out per million; retiring date; a detail
  view with everything in the model, including `source` and the description); "not offered by this
  provider" on unlisted route models; when the list was refreshed, and a refresh button. Admins edit;
  members see. shadcn-svelte components, design system in `docs/project/design-system/README.md`.
- The agent's page: banner "<Agent> can't think yet: choose a model key" linking to its Thinking
  page, or "Connect a model provider" linking to Integrations when the organisation has none; a
  warning badge on the Models and budget card. Both gone once a key is chosen.
- `scripts/recall-eval.ts` and `tests/fixtures/recall/run.ts`: the model comes from OpenRouter's
  `models.list` on the `.env` key; no back door.
- `scripts/check-architecture.ts`: fails when `src/lib/modules/thinking/**` or
  `src/lib/composition/**` names a vendor (`openrouter`, case-insensitive) outside comments in tests.

## Workstream D — proof (after A, B, C)

E2E per `E2E.md` on `preview:e2e` with the test providers; the existing suites; and the live proof:
on Sam's `.env` key, `models.list` from OpenRouter, then one `chat.converse` with a tool and one with
`webSearch` on the default `reply` model, both answered (tool call returned; citations returned).
Then the browser on preview, then deploy and production.
