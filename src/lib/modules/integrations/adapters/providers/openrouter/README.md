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
