# OpenRouter integration

Provides the `ai.generate` capability: the shared contract every model provider implements
(`chat.converse` and `models.list`, defined in `domain/ai-generate.ts`, models stage 1), plus its own
`chat.complete`. This is the reference provider for the "add a provider" journey and the worked
example behind the `LanguageModel` capability port.

- **Auth:** API key. The connection stores a single `apiKey` credential in the vault.
- **Transport:** `client.ts` — a Fetch client for `POST /api/v1/chat/completions` and
  `GET /api/v1/models`. No SDK.
- **Contract:** `operations.ts` declares `chat.complete` and re-exports the shared `chat.converse`
  and `models.list`, which the manifest declares exactly as the capability defines them (the shared
  contract suite fails it otherwise); `mapper.ts` turns vendor responses into the operations' outputs
  and vendor errors into the shared failure shape.

`chat.converse` is the conversation form: a whole message list in (`system`, `user`, `assistant`),
the reply plus usage out. It turns on OpenRouter's usage accounting, so the output carries input,
output, cached, and cache-write token counts and, when OpenRouter reports it, `costUsd` (what the
call was charged). The `thinking` module runs it to price and record every model call; a missing
`costUsd` means the caller prices the tokens itself.

**Reasoning** is sent as asked (`none` … `xhigh`, `max`) and never retried: the caller fits the effort
to what the model's `models.list` entry accepts. (Until models stage 1 the plug-in caught Muse Ember's
"reasoning is mandatory" 400 on `none` and asked again with `minimal`; that is gone.)

**Tools.** `tools` go out as `{ type: 'function', function: { name, description, parameters } }`;
`toolChoice` as `auto`, `none`, `required`, or `{ type: 'function', function: { name } }`. The calls
come back from `choices[0].message.tool_calls` as `toolCalls` (`id`, `name`, and the `arguments`
string as the model wrote it). Streamed, they arrive as `delta.tool_calls` pieces keyed by `index`
(the first piece carries `id` and name, later ones more of `arguments`), joined in index order.

**Web search.** `webSearch` sends OpenRouter's `web` plug-in with `engine: 'native'` (and
`max_results` when given): the model's own search, never a substitute engine, so a model without
native search answers without searching. OpenRouter documents `max_results` as ignored by native
search. Sources come back as `url_citation` annotations on the message (or on `delta.annotations`
when streamed) and leave as `citations`, each URL once; the searches made are read from
`usage.server_tool_use_details.web_search_requests` (or `usage.server_tool_use.web_search_requests`)
as `usage.searches`. OpenRouter calls the plug-in deprecated in favour of its `openrouter:web_search`
server tool, which it documents only on the Responses API; move when that reaches chat completions.
Both shapes are from OpenRouter's docs (2026-12-14) and replayed in `tools.test.ts`; the live proof
(models stage 1, workstream D) confirms them against the real API.

**Models.** `models.list` reads `GET https://openrouter.ai/api/v1/models` and maps each entry to the
shared `ListedModel` (`toListedModels` in `mapper.ts`): only entries whose `endpoints` include
`/api/v1/chat/completions` (an entry that names no endpoints is kept), so the `:batch` ids are left
out; prices from USD-per-token strings to USD per million tokens (`web_search` stays USD per search,
`request` USD per request); the long-context price from the `overrides` entry with
`min_prompt_tokens` (time-of-day overrides stay in `source`); `name` without the "Maker: " prefix;
`maker` from the id; `version` from `alias_target.slug` on a `~…-latest` alias, else `canonical_slug`
when it differs from the id; tools, search, reasoning, structure, and sampling from
`supported_parameters`, `reasoning`, and `pricing.web_search`; `evidence` from `benchmarks`, with
Artificial Analysis `intelligence_index` marked `general`. Nulls are omitted, never zeroed, and the
original entry rides along as `source`. A router whose price is `-1` (`openrouter/auto`) publishes no
price to budget by and is left out. Replayed from entries copied from the real list in
`fixtures/models.json` and `models.test.ts`.

The list is fetched straight from OpenRouter even when chat goes through AI Gateway: it is catalogue
metadata, not an inference call, so there is nothing for the gateway to log, cache, guard, or price,
and the gateway's OpenRouter provider documents only chat completions. The tenant's key travels as
it does for chat (the endpoint accepts none). `GET /api/v1/models/user` would filter the list by the
key's own guardrails and privacy settings; it is not used yet.

**Streaming.** `chat.converse` declares `streams: 'text'`. When the caller passes `onPartial` to the
executor, the handler sends `stream: true` and reads OpenRouter's server-sent events: `:` comment
lines are skipped, each `data:` chunk's `choices[0].delta.content` is passed up, `usage` comes from
the last chunk, and `data: [DONE]` ends it. The output is the same `{ text, model, usage }`, its
text the pieces joined, and the executor validates it and holds it to what was streamed. An `error`
chunk part-way maps as the same HTTP status would (a code that is not one reads as `unavailable`), a
body that stops before a finish reason or `[DONE]` is `unavailable`, and an event that cannot be
read is `provider-error`: a caller must discard what it was shown. A path that buffers the stream
(AI Gateway with Guardrails on) answers one JSON body, which is read as before and passed up in one
piece. Replayed from a recorded stream, with no network, in `stream.test.ts`.

**Cloudflare AI Gateway.** When the app sets `CF_ACCOUNT_ID`, `AI_GATEWAY_ID`, and the
`AI_GATEWAY_TOKEN` secret (read through the provider loader's setting reader, never from a tenant),
calls go to `https://gateway.ai.cloudflare.com/v1/<account>/<gateway>/openrouter/chat/completions`
(override the base with `AI_GATEWAY_BASE_URL`) instead of OpenRouter. The tenant's key still travels
as `Authorization`; the gateway token as `cf-aig-authorization`; `cf-aig-no-wholesale: true` keeps
billing on the tenant's key. `chat.converse` also takes optional `trace` (`agent`, `task`, `cause`,
sent with the organisation as `cf-aig-metadata`) and `price` (USD per token, sent as
`cf-aig-custom-cost`). Guardrail blocks (gateway codes 2016 and 2017) map to the `blocked` failure;
a rejected gateway token (2009) to `provider-error`, so the tenant is not told to reconnect. Tested
against a local HTTP server in `gateway.test.ts`. Setup: `docs/howto/cloudflare.md`.

To use it from a product, resolve a connection id for the tenant and either call the executor with
an operation id (`chat.converse`, `models.list`, `chat.complete`) or bind the connection to
`LanguageModel` with `createLanguageModel`.
See `docs/architecture/using-a-connection.md`.
