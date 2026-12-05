---
name: feature-builder
description: Define and deliver a feature stage after identity and styling are established. Use for a new vertical foundation slice, a horizontal expansion within an existing feature, or a rare shared-service stage. It locks the stage to plan, behavioural, E2E, and model-alignment documents under `features/<feature>/stage<n>/docs/`, then generates the owning domain types before implementation.
---

# Feature Builder

Use the identity plan as the product constraint and the design system as the execution constraint.
One feature stage delivers one independently useful, observable outcome.

## Preconditions

Read `docs/project/identity.md`, `docs/project/purpose.md`, the design system, and
`docs/project/model.md`. Read the prior stage for the feature and only the owning context's
behaviour documents. Then read the architecture feature walkthrough and inspect the owning module.

If identity lacks the person, outcome, vocabulary, or journey this feature depends on, stop and
return to identity work. If styling direction has not yet been realised for a user-facing feature,
stop and create the styling slice first.

## Stage layout

Create and maintain this exact layout:

```text
features/<feature-name>/
  stage<n>/
    docs/
      plan.md
      behavioural.md
      E2E.md
      models.md
```

Use a stable lowercase kebab-case feature name and consecutive stage names such as `stage1` and
`stage2`. `stage1` is the foundation. A later stage is a horizontal expansion only within the same
feature; it extends the prior proven outcome along one dimension. A cross-feature concern is a
shared-service stage with an explicit owner, contract, and named consumer-adoption stages.

## Lock the stage before code

Create all four documents before writing implementation code. They are one delivery contract:

- **`plan.md`** — feature and stage identity, owner, foundation/expansion/shared-service type,
  user outcome, scope and non-goals, dependencies, decision status, and the smallest test-first
  delivery plan through browser proof.
- **`behavioural.md`** — product vocabulary, user-centred definitions of done in the form “As a
  [user], I want [action], so that [outcome],” and concrete Given/When/Then acceptance examples.
  Include applicable admin behaviour; do not describe components, SDKs, or tables.
- **`E2E.md`** — one or more browser or HTTP journeys derived from the user-centred definitions of
  done. Map every scenario to its user statement and acceptance examples, including the relevant
  success, empty, error, loading, permission, and narrow/desktop states.
- **`models.md`** — the stage's model diff and a link to the relevant entries in
  `docs/project/model.md`. State entities, ownership, lifecycle, relationships, access, storage,
  deletion, and coordination changes—or explicitly state “no global model change.” Update the
  global model when the stage changes its truth; never duplicate it or make a schema decision from
  an assumption. Name every generated or changed domain type and its source path; state “no domain
  type change” when none is needed.

No implementation starts until these four documents agree on the same user, outcome, vocabulary,
scope, and proof.

## Generate the model types

Once `models.md` is locked, create or update the owning module's executable product types under
`src/lib/modules/<context>/domain/`, before ports, adapters, routes, or UI. Use product language;
keep Cloudflare and vendor types out of the domain. Add or update the pure invariant tests with the
same vocabulary. These TypeScript declarations are the executable counterpart to the global model;
they are not generated mechanically from Markdown and must not duplicate vendor or storage shapes.

For a stage with no model change, do not invent a type solely to satisfy this step. Record the reason
in `models.md` and proceed with the existing domain vocabulary.

## Deliver

1. Select the owning bounded context, update the global model for any accepted model change, and
   generate or update the domain types named in `models.md`.
2. Write the failing domain or application test using the behavioural vocabulary.
3. Implement the smallest complete vertical path through domain, port, adapter, public entry, and
   route/UI as appropriate.
4. Add the E2E proof specified in `E2E.md`; trace it to the definition of done, not implementation
   details.
5. Update the four stage documents and relevant behaviour fact if delivery changes an observable
   promise.

Plan only the foundation and its immediate possible expansion dimension. Use outcome evidence after
delivery to decide whether to create the next stage, choose another dimension, or stop.

## Storage and coordination

Keep product contracts in the owning module's `ports/` and Cloudflare implementations in its
`adapters/`. Record a new KV, R2, D1, or Durable Object binding in `wrangler.jsonc`; its TypeScript
definition is generated in `worker-configuration.d.ts`. Durable Objects are for a named entity's
coordination, ordered work, alarms, or durable coordination state—not a general data store.

## Verify

Run the narrow failing test first, then the affected suite. Before handoff run:

```sh
bun run check
bun run architecture:check
bun run lint
```

Exercise the documented E2E journey. Report the stage path, user outcome, global model alignment,
and executable proof.
