# Product identity plan

This is the pre-execution product knowledge for an adopting product. It captures the facts that
must constrain later styling, modelling, and vertical slices. It does not rename packages, choose
stores, define schemas, or configure routes.

## Identity outputs

The identity conversation maintains this plan and [`purpose.md`](purpose.md). It leaves behind:

- the first person, setting, and device;
- the first useful outcome;
- product vocabulary, anti-goals, and what the product is not;
- template capabilities to keep, defer, or remove;
- high-level user experiences and applicable admin experiences;
- a navigation model derived from those experiences;
- a styling direction and decision filter; and
- an ordered path to the foundation slice and its immediate possible expansion.

## Template context

- The application is a SvelteKit app on Cloudflare Workers with an authenticated shell.
- The template supports D1, KV, R2, and Durable Objects, but every adopting product is expected to
  modify and extend it. A starter capability is not evidence that the product needs it.
- Existing integrations, billing, authentication, diagnostics, and webhook capabilities are starter
  examples, not product commitments.
- `docs/architecture/README.md` constrains later implementation; it is not an identity decision.

## Confirmed identity

Record only decisions the team has accepted. Keep [`purpose.md`](purpose.md) aligned with them.

- **First person, setting, and device:** To be discovered.
- **First useful outcome:** To be discovered.
- **Product vocabulary:** To be discovered.
- **What this product is not / anti-goals:** To be discovered.
- **Styling direction:** To be discovered. One sentence only; for example, “dense,
  operational, no marketing chrome.”
- **High-level navigation model:** To be discovered from experiences, not invented as route
  implementation.
- **Decision filter:** To be discovered.

## Template capabilities

| Capability | Keep, defer, or remove | Why | Status |
| --- | --- | --- | --- |
| To be decided | | | assumed |

## High-level experiences and navigation

Describe each user’s path to an outcome, including an administrator when the product has one. Then
name the destination the experience needs. Do not define routes, data shape, or component structure.

| Person | Starting moment | Action | Useful outcome | Navigation destination | Status |
| --- | --- | --- | --- | --- | --- |
| To be decided | | | | | assumed |

## Open questions

1. Who is the first person, what are they trying to accomplish, and in what setting and device
   context?
2. What is the first moment where the product creates a useful outcome for them?
3. Which product terms and anti-goals keep the product focused?
4. Which template capabilities support that outcome, and which are explicitly deferred or removed?
5. Which high-level user and, if applicable, admin experiences determine navigation?
6. What one-sentence styling direction should guide later styling work?

## Ordered path to slices

Plan only the foundation slice and its immediate possible expansion dimension. Do not specify a
catalogue of future slices before outcome evidence exists.

```text
identity -> styling slice -> product model -> foundation slice definition -> behaviour and implementation
```

Styling work turns the loose direction into a design system by theming the shell and proving states
on real screens. Modelling work defines `model.md` when an accepted feature stage needs entities,
access, storage, or coordination decisions. `feature-builder` then creates the stage's plan,
behavioural, E2E, and model-alignment documents under `features/<feature>/stage<n>/docs/` and
converts identity constraints into testable delivery work.

## Not identity work

Do not create a design system, token set, component rules, state catalogue, global data model,
storage decision, behavioural fact, detailed slice definition, schema, route, or implementation
during identity work. Record unresolved matters as open questions for the later stage that owns
them.
