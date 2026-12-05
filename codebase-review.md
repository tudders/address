# Codebase review: starter template → prompted MVP conversion

Date: 2026-07-20. Verified against the working tree (`architecture:check` passes, 61/61 unit tests pass, `svelte-check` clean, `prettier` fails).

**Verdict: the architecture layer is excellent; the conversion layer is broken.** An agent told "add a feature as a vertical slice inside this app" is extremely well served. An agent told "turn this template into my app" hits a broken identity script, a half-applied rename, hardcoded demo copy on every rebranding surface, and a redesign of the whole onboarding flow (`review.md`) that exists only as an untracked, unimplemented note. The gap between the two is exactly the stated goal of this template.

---

## What's genuinely strong — keep it

- **`billing` and `webhooks` are among the best reference implementations seen in a starter.** Docs and code match exactly (the 7-file reading order in `adding-a-feature.md` is real). Pure domain, domain-language ports, quarantined Stripe, claim-first idempotency, in-memory use-case tests, honest known-limits notes in READMEs. `diagnostics` is a solid second example of multi-adapter coordination.
- **The checker + skills + docs form a coherent guidance system.** `bun run architecture:check` enforces the dependency rules in CI; six on-demand skills cover the real workflows; AGENTS.md → tech.md → architecture docs is a clean reading path for an agent.
- **Test culture is demonstrated, not just preached** for domain/application layers (`apply-billing-event.test.ts` against a hand-written fake is the canonical pattern). E2E covers the full OTP journey.
- The `[section]` catch-all resolving placeholder routes from `product.nav` is a clever mechanism.

## P0 — broken things that defeat the goal

1. **ignore 1**
2. **`bun run integration:new` breaks `bun run lint`.** Generated `manifest.ts`, `provider.ts`, and both regenerated registries fail `prettier --check` (verified by running the generator in a temp dir). First provider scaffold → next CI run red.
3. **The committed tree fails its own CI.** Tracked `.hygiene/hygiene.md` fails prettier, so `bun run lint` is red on a clean checkout.
4. **A real production `database_id` is sitting uncommitted in `wrangler.jsonc`** (`7dcbc488-…`, renamed `sveltekit-batter`). The committed version is clean, but one careless commit and every clone's `db:migrate:remote` targets the author's database. Commit the rename without the id, or revert.
5. **Four names, one repo** — a half-applied identity run: `package.json` (`svlkt-cldflre-betauth-strp-starter-culture`), working `wrangler.jsonc` (`sveltekit-batter`), `product.ts`/`tech.md` (`Starter Culture`), `wrangler.dev/local.jsonc` (`starter-culture-*`), README H1 (`Sveltekit Batter`, plus typo "R1"). A template's own identity must be the demonstration of the identity flow.

## P0 — the conversion journey doesn't exist yet

6. **Identity is interactive-only.** `prompt()` REPL; no `--from` flag, no agent path. `review.md` specifies the right fix (slots + `/start` skill + thin `product:apply` script over the already-pure `buildProductFile`/`normalizeSlug`) but is untracked, unimplemented, and linked from nothing. This is the single biggest gap for "ready for prompting."
7. **Every rebranding surface is hardcoded.** Landing hero/features/logo (`routes/+page.svelte`), login marketing panel, "Run `bun run identity`" cards that persist _after_ identity runs (shell + `app/+page.svelte`), and — the trap — `tests/e2e/starter.e2e.ts:5` asserts the starter hero copy, so rewriting the landing reds the suite with no doc saying so. Also untouched by the script: dev/local/auth-runtime wrangler names, D1 `database_name`, better-auth `appName`. And `audience` is collected but consumed nowhere.
8. **No module scaffolding.** Integrations get `integration:new`; a bounded context — the actual unit of MVP work — is hand-created by copying billing. There is also zero guidance on excising `billing`/`webhooks`/`diagnostics`/Stripe when the target app doesn't need them.
9. **Checker holes where docs promise teeth.** Documented-but-unenforced: Cabidela route quarantine, vendor-named/`services`/`helpers` bans, `prerender`/`ssr = false` bans, client.ts browser-safety, provider contract gate before registry generation. Undocumented-but-enforced: root-level TS ban. And `auth/server/` (non-canonical layer name) escapes _all_ layer rules — the module `hooks.server.ts` points at is the one the checker can't see.

## P1 — confuse-an-agent issues

- **The `workspace` trap**: a hollow "module" with a dead `item` table (migrated, never used) and unused type exports through its public entry — an agent may build on it instead of creating a bounded context.
- **Two placeholder mechanisms**: `[section]` catch-all vs. hardcoded `app/{people,projects,settings}` pages that shadow it and go stale when nav is renamed.
- **"Source-generic" webhook route isn't**: `x-webhook-signature` is hardcoded in `api/webhooks/[source]/+server.ts:17`, contradicting `adding-a-feature.md:85`.
- **Stale doc references**: better-auth SKILL.md points at nonexistent `src/lib/server/auth` paths; ADR 0002 claims a landing session-branch that isn't implemented; README says "Five project skills" (six exist); AGENTS.md prefers a codebase-memory MCP that isn't configured anywhere in-repo; `integrations-at-scale.md` describes queues/workflows as present (no bindings exist).
- **Empty ghost dirs** (`src/lib/server/*`, `src/lib/hooks`, `src/lib/vitest-examples`, `src/routes/demo`) suggest sanctioned extension points the architecture forbids; `src/lib/index.ts` is create-svelte boilerplate.
- **Tracked junk**: `bash.exe.stackdump`, `.hygiene/` scratch notes, `definitions/` (a README describing an undecided layout). Untracked noise: `output/` (not gitignored), `auth-schema.db`, `.playwright-cli/` session logs.
- **No Miniflare adapter pattern**: the only Miniflare test tests Miniflare itself. D1 repositories — where idempotency-by-insert actually lives — have no tests, so "test-first against real bindings" has no in-repo example to copy.

## Recommendation

`review.md`'s direction is right; don't redesign it, implement the minimum of it:

1. **Same-day hygiene** (unblocks CI, protects the database): resolve the `wrangler.jsonc` id, delete tracked junk and ghost dirs, fix the four-way name to _one_ name, format `.hygiene` or untrack it, add `output/` to gitignore, fix the six stale doc references.
2. **Fix the generators**: emit `soon` in `buildProductFile` (update `identity.spec.ts`), run prettier on generated integration files, make `identity` parse JSONC safely (or strip the comment hazard by writing pure JSON).
3. **Implement review.md's core, thin version**: extract identity's pure writers into `bun run product:apply --from <file|dir>`; create `product/slots/` (nav, audience, design-system drop zone); add a `/start` skill that inventories slots, applies what's ready, and reports gaps. Keep `identity` as a pointer to it.
4. **Add `module:new`** mirroring `create-integration.ts` — skeleton with README/client/server/domain + a passing domain test, so "scaffold first slice" is one command.
5. **Parameterize or flag the demo surfaces**: landing/login/shell cards derive from `product.ts` or carry a visible "rewrite me" marker, plus one line in the docs that `starter.e2e.ts` pins landing copy and must move with it.
6. **Close the worst checker holes**: ban Cabidela outside `shared/validation`, ban `services/|helpers/|vendor-named` dirs, either recognize `auth/server/` as a layer or rename it to canonical `application/`, and either fix or delete the `workspace` module and its dead table.

Items 1–2 are hours, not days, and they convert this from "great architecture docs with a broken front door" into a template that actually survives its own quickstart. Items 3–4 are what make it _promptable_.
