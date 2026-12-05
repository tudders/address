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
