# Cloudflare operations

## Deploy Worker updates with Wrangler

The application, static assets, and `AuthRateLimiter` Durable Object deploy together as one
Cloudflare Worker. Run deployment commands from the repository root.

1. Install the locked dependencies:

   ```sh
   bun install --frozen-lockfile
   ```

2. Confirm Wrangler is authenticated with the intended Cloudflare account:

   ```sh
   bunx wrangler whoami
   ```

3. Build and validate the deployment bundle without publishing it:

   ```sh
   bun run build
   bunx wrangler deploy --dry-run
   ```

4. Deploy the production Worker:

   ```sh
   bun run deploy
   ```

   This script rebuilds the application and runs `wrangler deploy` using the production bindings
   in `wrangler.jsonc`.

5. Open the Worker URL printed by Wrangler and verify the updated behaviour. Check Cloudflare's
   Worker logs if the deployment succeeds but a request fails.

If the update includes D1 migrations, review them first and apply them as a separate, deliberate
production operation:

```sh
bun run db:migrate:remote
```

### Never deploy the local Miniflare configuration

Miniflare is the local Worker emulator, not a deployment target. `wrangler.local.jsonc` and local
binding state are only for development, preview, and tests.

Do **not** run `wrangler deploy --config wrangler.local.jsonc`, and do not treat successful local
Miniflare migrations or data as evidence that production was updated. Production deployments must
use the repository's default `wrangler.jsonc`; production D1 migrations must use the explicit
`--remote` command above.

See [Cloudflare secrets](cloudflare-secrets.md) for generating, storing, and inspecting Worker
secret metadata.

## AI Gateway: one-time setup

Model calls (the `thinking` module, through the OpenRouter integration) go through Cloudflare AI
Gateway once `CF_ACCOUNT_ID`, `AI_GATEWAY_ID`, and `AI_GATEWAY_TOKEN` are all set; until then they go
straight to OpenRouter, as they do locally. The gateway adds logs (tagged with `org`, `agent`,
`task`, and `cause`), a second cost record, and guardrails. The owner still pays: each call carries
the owner's own OpenRouter key and `cf-aig-no-wholesale: true`, so the gateway never falls back to
Cloudflare's billing. Budgets are still decided by each agent's `ThinkingLedger`, never by the
gateway.

Do this once per Cloudflare account, as a deliberate production operation.

1. **Find the account id** (not a secret):

   ```sh
   bunx wrangler whoami
   ```

2. **Create the gateway** `address`: authenticated, logging on, no caching (every prompt is
   different) and no gateway rate limit (budgets live in the ledger). Use an API token with the
   `AI Gateway: Edit` permission, held only in your shell:

   ```sh
   export CF_ACCOUNT_ID=<account id>
   export CF_API_TOKEN=<token with AI Gateway: Edit>
   curl -sS -X POST "https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT_ID/ai-gateway/gateways" \
     -H "Authorization: Bearer $CF_API_TOKEN" \
     -H "Content-Type: application/json" \
     --data '{
       "id": "address",
       "authentication": true,
       "collect_logs": true,
       "cache_ttl": 0,
       "cache_invalidate_on_update": false,
       "rate_limiting_interval": 0,
       "rate_limiting_limit": 0,
       "rate_limiting_technique": "fixed"
     }'
   ```

   Check it: `curl -sS -H "Authorization: Bearer $CF_API_TOKEN"
"https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT_ID/ai-gateway/gateways/address"`.

3. **Create the gateway's auth token.** In the dashboard: AI → AI Gateway → `address` → Settings →
   Authenticated Gateway → Create authentication token (an API token with `AI Gateway: Run` on this
   account). Copy it once, then store it as a Worker secret, never in a file:

   ```sh
   bunx wrangler secret put AI_GATEWAY_TOKEN
   ```

4. **Turn on guardrails.** Dashboard: AI Gateway → `address` → Guardrails → On. Evaluate **prompts**
   and **responses**; set the prompt-injection and unsafe-content hazard categories to **Block**,
   the rest to **Flag**. A blocked call reaches the app as gateway error 2016 (prompt) or 2017
   (response) and becomes the `screened` refusal. Guardrails make the gateway buffer the whole
   answer (no streaming), which is how the app calls OpenRouter today anyway. Guardrails are
   documented for Workers AI traffic; whether they evaluate OpenRouter traffic is unverified, which
   is why the app screens content itself as well (ADR 0005).

5. **Point the app at it.** In `wrangler.jsonc`, set the two plain vars and deploy:

   ```jsonc
   "vars": { "APP_ENV": "production", "AI_GATEWAY_ID": "address", "CF_ACCOUNT_ID": "<account id>" },
   ```

   ```sh
   bun run gen      # regenerate worker-configuration.d.ts for the new var values
   bun run deploy
   ```

   The gateway URL defaults to
   `https://gateway.ai.cloudflare.com/v1/<CF_ACCOUNT_ID>/address/openrouter/chat/completions`. If
   Cloudflare's OpenRouter endpoint moves to the `/openrouter/v1/` form, set the var
   `AI_GATEWAY_BASE_URL` to `https://gateway.ai.cloudflare.com/v1/<CF_ACCOUNT_ID>/address/openrouter/v1`
   instead of changing code.

6. **Verify.** Send a test thought from an agent's thinking page (`/app/agents/<handle>/thinking`),
   then open AI Gateway → `address` → Logs: the request shows provider `openrouter`, the
   `org`/`agent`/`task`/`cause` metadata, and a cost. A 401 with gateway code 2009 means the
   `AI_GATEWAY_TOKEN` secret is wrong.

To route straight to OpenRouter again, set `AI_GATEWAY_ID` to `""` and deploy.

## Durable Object migrations for thinking

`ThinkingLedger` (one per agent, tag `v4`) and `ThinkingRollup` (one per organisation, tag `v5`) are
created by `wrangler deploy` from the `migrations` list in `wrangler.jsonc`. Never edit a shipped
tag; add the next one.
