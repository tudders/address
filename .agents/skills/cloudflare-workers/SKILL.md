---
name: cloudflare-workers
description: Configure, implement, test, or deploy Cloudflare Workers capabilities in this repository. Use for Wrangler, D1, KV, R2, Durable Objects, Workers AI, bindings, Miniflare, migrations, secrets, and edge-runtime behavior.
---

# Cloudflare Workers

Use `wrangler.jsonc` as the binding source of truth and regenerate `worker-configuration.d.ts` after binding changes.

1. Keep the SvelteKit Worker wrapper in `worker.js`; export Durable Object classes from it.
2. Access bindings through `event.platform.env` or a server module that receives `Env` explicitly.
3. Generate SQL with `bun run db:generate`; apply it with Wrangler locally before remote environments.
4. Store secrets with `wrangler secret put`; never add them to Wrangler vars or committed env files.
5. Use KV for ephemeral/cache data, D1 for relational truth, R2 for objects, and Durable Objects for strongly coordinated state.
6. Do not invoke Workers AI in local tests; it can use the remote account and incur usage.
7. Validate with Miniflare-backed tests, `bun run build`, and `wrangler deploy --dry-run` before deployment.

Treat local and production bindings as distinct state. Never test destructive migration behavior against production.
