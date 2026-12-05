# Review notes — product start workflow

Captured from planning discussion. Not yet implemented.

## Direction

For a new product, define **slots** first, then populate them. Slots are product inputs filled before (or between) implementation passes — not free-form chat memory and not the long-term runtime config.

As the process matures, more slots will be added. Early set:

| Slot                 | Purpose                                          | Typical source                     | What it drives                                      |
| -------------------- | ------------------------------------------------ | ---------------------------------- | --------------------------------------------------- |
| **1. Design system** | Tokens, type, density, component map             | External drop-in into a fixed path | `layout.css`, shadcn theme, shell chrome            |
| **2. MVP nav / IA**  | Authenticated information architecture           | Brief / sketch                     | `product.nav`, placeholder routes, first module map |
| **3. Audience**      | Demographics, jobs-to-be-done, constraints, tone | Research / brief                   | Copy, CTAs, auth messaging, feature priority        |

Later candidates: billing catalog, glossary, integration list, etc.

## Entry point: `/start` skill over interactive `identity`

**Prefer a skill like `/start` as the human/AI front door**, not `bun run identity` as the primary UX.

Reasons:

- Design systems are files to interpret, not CLI form fields.
- Agents already load skills on demand; a start skill fits that model.
- Slots can be progressive: apply what is ready, report gaps, do not block the whole app on incomplete briefs.
- Audience should stay as a durable brief (demographics + JTBD), not a single string that is thrown away after codegen.

Keep a thin, pure **apply** script underneath (extract/rename today’s `identity` pure functions: slug, `product.ts`, package/worker names, nav hrefs). No REPL as the main path; optional non-interactive:

```sh
bun run product:apply --from product/slots
```

| Layer                      | Owns                                                                                                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------ |
| **Skill `/start`**         | Orchestration, reading rich inputs, progressive prompts, design-system mapping judgment, “what’s next” |
| **Script `product:apply`** | Deterministic, testable file writes from structured slot data                                          |
| **Checks**                 | Fail on contract/architecture violations after apply                                                   |

So: `/start` supersedes interactive identity as the entrypoint; identity’s pure writers become the apply engine. Do not put all mutation logic only in skill prose.

## Proposed layout

`definitions/` already aims at contracts-before-code. Product slots fit that idea, but as **product-brief slots**, not storage contracts. Sketch:

```text
product/                    # or definitions/product/
  README.md                 # slot catalog + readiness rules
  slots/
    design-system/          # drop zone + manifest
      SPEC.md | tokens.json | ...
    nav/
      mvp.yaml              # labels, hrefs, soon?, owned-by module?
    audience/
      profile.md            # demographics, JTBD, constraints
  status.json               # optional: empty | ready | applied per slot
```

Fixed paths matter more than format: agents and scripts need a stable place to look.

## Design-system slot

- External source lands only under the fixed drop zone; do not invent tokens in chat when a spec file exists.
- Manifest declares what is authoritative (tokens JSON vs markdown vs export).
- Apply maps into existing Tailwind v4 semantic tokens (`layout.css`) and owned shadcn primitives; prefer mapping over rewriting component architecture.
- Document gaps when the external system exceeds current primitives.

## Workflow

1. Clone / open template.
2. Fill or drop slots (especially design system from outside).
3. Run `/start`: inventory slots → apply ready ones (order: identity shell → nav → design system → audience-derived copy) → leave clear TODOs for empty slots.
4. Scaffold first vertical slice only after nav names the capability (still copy `billing`).
5. Re-run `/start` as more slots mature (idempotent re-apply).

Do not require every slot complete to run the app. Gate only the surface each slot owns (e.g. no UI polish without design system; no landing rewrite without audience).

## Keep / change

| Keep                                                             | Change                                                         |
| ---------------------------------------------------------------- | -------------------------------------------------------------- |
| Pure writers (`buildProductFile`, slug, package/wrangler rename) | Drop interactive `prompt()` as primary UX                      |
| Placeholder nav → routes behavior                                | Drive from `slots/nav` schema, not comma-separated string only |
| `product.ts` as what the app reads                               | Treat it as **compiled output** of slots, not source of truth  |
| Architecture rules / billing as reference module                 | Unchanged; slots do not replace modules                        |

Optional: leave `bun run identity` as a thin pointer to `/start` or `product:apply` so old docs do not mislead.

## Implementation order (when building this)

1. Slot tree + schemas / readiness rules
2. `/start` skill: apply ready slots, report gaps
3. Deprecate interactive identity as the main path

## Opinion

Slots + `/start` is the right maturity step for AI-shaped products on this template. Interactive identity was a good bootstrap; it does not scale to external design systems or multi-source product definition.
