# Project spine

The project moves from pre-execution identity into delivery through connected sources of truth:

1. [`identity.md`](identity.md) and [`purpose.md`](purpose.md) establish who the product serves,
   the first outcome, product language, anti-goals, template keep/defer choices, high-level user and
   applicable admin experiences, navigation model, styling direction, and decision filter.
2. The [design system](design-system/README.md) is created by styling work that themes the shell and
   proves states on real screens. It is an execution artifact, not an identity output.
3. [`model.md`](model.md) maps entities, containment and reference relationships, cardinality, route
   scope, people and access, tenancy lineage, and storage decisions before local schemas or object
   paths are designed.
4. [`../../features/`](../../features/) holds each feature's staged delivery contract: plan,
   behaviour, E2E proof, and a model diff aligned with the global model.
5. [`behaviour/`](behaviour/) records observable product facts, grouped by the bounded context that
   owns their language and lifecycle.
6. Domain types and port interfaces under `src/lib/modules/<context>/domain` and `ports` encode that
   language as executable contracts.
7. [`../architecture/README.md`](../architecture/README.md) constrains where implementation belongs
   and how dependencies flow.

## Trace a feature

```text
identity and purpose -> styling slice -> product model -> slice definition -> behavioural fact -> domain types and ports -> implementation -> tests
                              design system -------------> module UI
                              architecture --------------> every code boundary
```

Documentation states intent and observable facts. Types state vocabulary and boundaries. Tests prove
examples. Do not copy type definitions into prose or treat a test implementation as the product
purpose.

Use the repository's `project-identity` skill only to establish or revise pre-execution identity.
It produces the identity plan, purpose, and path into slices; styling, modelling, and slice
definition are later work.
