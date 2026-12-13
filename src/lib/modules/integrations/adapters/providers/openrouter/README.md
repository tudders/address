# OpenRouter integration

Provides the `ai.generate` capability through the `chat.complete` operation. This is the reference
provider for the "add a provider" journey and the worked example behind the `LanguageModel` capability
port.

- **Auth:** API key. The connection stores a single `apiKey` credential in the vault.
- **Transport:** `client.ts` — a Fetch client for `POST /api/v1/chat/completions`. No SDK.
- **Contract:** `operations.ts` declares the `chat.complete` input/output schemas; `mapper.ts` turns
  the vendor response into a `GenerationResult` and vendor errors into the shared failure shape.

`chat.converse` is the conversation form: a whole message list in (`system`, `user`, `assistant`),
the reply plus usage out. It turns on OpenRouter's usage accounting, so the output carries input,
output, cached, and cache-write token counts and, when OpenRouter reports it, `costUsd` (what the
call was charged). The `thinking` module runs it to price and record every model call; a missing
`costUsd` means the caller prices the tokens from its own catalogue.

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
`operationId: 'chat.complete'` or bind the connection to `LanguageModel` with `createLanguageModel`.
See `docs/architecture/using-a-connection.md`.
