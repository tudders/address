# Project skills

Load only the skill needed for the current task:

| Skill                  | Path                                           | Use for                                                                                             |
| ---------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `project-identity`     | `.agents/skills/project-identity/SKILL.md`     | Pre-execution purpose, people, vocabulary, journeys, navigation, and styling direction              |
| `feature-builder`      | `.agents/skills/feature-builder/SKILL.md`      | Feature stages, vertical/horizontal slices, plans, behaviour, E2E proof, model alignment, and types |
| `sveltekit-project`    | `.agents/skills/sveltekit-project/SKILL.md`    | Routes, server data, runes, snippets, forms, invalidation, error boundaries, SSR, vertical slices   |
| `shadcn-tailwind`      | `.agents/skills/shadcn-tailwind/SKILL.md`      | Components, tokens, layout, responsive UI                                                           |
| `cloudflare-workers`   | `.agents/skills/cloudflare-workers/SKILL.md`   | Bindings, Wrangler, Miniflare, migration, deploy                                                    |
| `playwright-e2e`       | `.agents/skills/playwright-e2e/SKILL.md`       | Critical browser journeys and CI debugging                                                          |
| `better-auth`          | `.agents/skills/better-auth/SKILL.md`          | OTP, OAuth, sessions, Turnstile, auth schema                                                        |
| `cabidela-validation`  | `.agents/skills/cabidela-validation/SKILL.md`  | Validating forms, JSON bodies, schema errors                                                        |
| `integration-platform` | `.agents/skills/integration-platform/SKILL.md` | Providers, connections, credentials, capabilities, execution, webhooks, sync, and integration use   |

Each skill's name and description are available for discovery. Read a relevant `SKILL.md` completely
when its topic is in scope; its body loads only on invocation. Some skills keep deeper guidance in a
`references/` directory — the `SKILL.md` says which file to load for which task, so load only that
file on demand.

This directory is the single source of truth. `.claude/skills` is a gitignored filesystem link to it,
recreated on install by `scripts/link-claude-skills.ts`, so Claude Code discovers the same skills
natively. Edit skills only here.
