# Sveltekit Batter - a starter dough for your app, using Cloudflare Workers, D1, R1, KV, DO, email; Better-auth; Stripe;

An opinionated SvelteKit starter for Cloudflare Workers with passwordless authentication, an authenticated application shell, a product-identity-to-vertical-slices workflow, and test/deploy automation.

## Included

- Svelte 5 runes and SvelteKit on Cloudflare Workers
- Tailwind CSS v4 and owned shadcn-svelte components
- Better Auth with D1, KV-backed sessions, Durable Object rate limits, email OTP, optional Google OAuth, Cloudflare Email Service delivery, and Turnstile
- D1 and Drizzle migrations, KV, R2, Durable Objects, and Workers AI bindings
- Vitest, Miniflare platform coverage, Playwright OTP coverage, and GitHub Actions
- Eight project skills that remain unloaded until their topic is in scope
- Enforced domain modules and a generated, contract-tested provider system designed for 100+ integrations

## Start a project

Use Bun 1.3+ and Node 22 (the repository includes `.nvmrc` and `.node-version`). Bun remains the package manager and command runner; Vite and Playwright use the pinned Node runtime.

```sh
bun install
bunx playwright install chromium
Copy-Item .env.example .env # PowerShell
bun run db:migrate:local
bun run dev
```

On macOS/Linux, use `cp .env.example .env`. `bun run dev` starts Vite and the auxiliary
Durable Object used for atomic auth rate limiting. The local OTP defaults to `111111`; remove
`DEV_OTP` when testing generated codes or real delivery.

Start with the `project-identity` skill as a conversation. It establishes or extends the design
system; explores audience, device, journey, navigation, and app-wide data; and produces persistent
identity, purpose, design, data-model, and slice-roadmap documents under `docs/project/`. Every
accepted slice then has a defined purpose, scope, functional and behavioural goals, data impact,
experience states, architecture/pattern choices, TDD, and E2E proof before implementation. Runtime
and deployment configuration change only in separately reviewed slices.

## Commands

| Command                        | Purpose                                                |
| ------------------------------ | ------------------------------------------------------ |
| `bun run dev`                  | Start SvelteKit development with local bindings        |
| `bun run check`                | Generate/check Worker types and run Svelte diagnostics |
| `bun run lint`                 | Check formatting and ESLint                            |
| `bun run test:unit`            | Run Vitest and Miniflare tests                         |
| `bun run test:e2e`             | Build a local Worker and run Playwright                |
| `bun run db:generate`          | Generate SQL from the Drizzle schema                   |
| `bun run db:migrate:local`     | Apply migrations to local D1                           |
| `bun run db:migrate:remote`    | Apply migrations to remote D1                          |
| `bun run architecture:check`   | Enforce module boundaries and provider structure       |
| `bun run integration:new jira` | Scaffold a provider and regenerate its registries      |
| `bun run deploy`               | Build and deploy with Wrangler                         |

## Production setup

Wrangler can provision the D1, KV, and R2 resources declared without IDs. Before deploying, onboard
the sending domain to Cloudflare Email Service and set `MAIL_FROM` to an address on that domain. The
production Wrangler configuration sets `APP_ENV=production` and binds Email Service as `EMAIL`, so a
deployment can never fall back to logging OTPs. Configure these values with `wrangler secret put`:

```text
BETTER_AUTH_SECRET
BETTER_AUTH_URL
TRUSTED_ORIGINS
GOOGLE_CLIENT_ID
GOOGLE_CLIENT_SECRET
TURNSTILE_SECRET_KEY
MAIL_FROM
```

Set `PUBLIC_TURNSTILE_SITE_KEY` as a non-secret Worker variable. Workers AI is bound but not called by the starter or its tests.

For GitHub deployment, add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` as repository or environment secrets, then run the manual deployment workflow.

## Project guidance

- [Project purpose and behavioural spine](docs/project/README.md)
- [Design system](docs/project/design-system/README.md)
- [Architecture](tech.md)
- [Module rules](docs/architecture/README.md)
- [Integrations at scale](docs/architecture/integrations-at-scale.md)
- [Contributor instructions](AGENTS.md)
- [On-demand skill index](.agents/SKILLS.md)
