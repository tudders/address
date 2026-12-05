---
name: project-identity
description: Establish or revise the pre-execution product knowledge that constrains later styling and vertical slices: high-level user and applicable admin experiences, navigation, first person and setting, first outcome, vocabulary, anti-goals, template keep/defer choices, decision filter, and styling direction. Use when product identity is unclear, when adopting this template, renaming a product, or resolving high-level product direction. Do not use it to create a design system, data model, schema, or implementation slice.
---

# Project Identity

Treat `docs/project/identity.md` and `docs/project/purpose.md` as pre-execution product knowledge.
Identity tells later work what must remain coherent; it does not perform that work.

## Outputs

Maintain only these identity artifacts:

1. `docs/project/identity.md`: accepted facts, assumptions, open questions, template capabilities to
   keep or defer, high-level user and applicable admin experiences, navigation model, styling
   direction, and an ordered path to the first slice.
2. `docs/project/purpose.md`: purpose, people, desired outcomes, vocabulary, principles, non-goals,
   and a decision filter.

An identity conversation must not create or update a design system, `model.md`, a behavioural fact,
a detailed slice definition, a schema, domain type, route, or implementation. Record an unknown as
an open question rather than forcing an execution decision.

## Load context

1. Read `docs/project/identity.md` and `docs/project/purpose.md`.
2. Read `tech.md` only to understand the template capabilities that may be retained or deferred.
3. Read supplied research, screens, or product material as evidence about people, journeys, and
   language. Do not treat it as authority for routes, storage, or visual tokens.

Do not load the design system, model, slice definitions, architecture walkthrough, or module code
unless the request has explicitly moved beyond identity.

## Shape identity

Lead a conversation rather than assuming a finished vision. Separate accepted facts, working
assumptions, and open questions.

1. Identify the first person, their setting, device, and the moment being improved.
2. Name the first useful outcome in product language.
3. Establish the product vocabulary, what the product is not, and anti-goals that prevent scope
   drift.
4. Decide which template capabilities are retained, deferred, or removed; do not infer a need from
   a starter capability.
5. Describe the first user journeys and applicable admin journeys. For each, record the person,
   starting moment, action, and outcome; leave instance selection and data shape for modelling.
6. Define a high-level navigation model from those journeys: the destinations a person needs and
   why. Do not decide route implementation, data loading, or component composition.
7. Record at most a sentence of styling direction, such as "dense, operational, no marketing
   chrome." Do not create tokens, component rules, state catalogues, or a design-system document.
8. Write a decision filter that a later agent can apply without this conversation.
9. Order only the path to the foundation slice and its immediate expansion dimension. Do not invent
   a detailed future-slice backlog.
10. Update `identity.md` and `purpose.md` with the accepted facts, assumptions, and open questions.

## Handoff sequence

```text
identity -> styling slice -> product model -> foundation slice definition -> behaviour and implementation
```

- **Styling work** turns the loose design direction into a design system by theming the shell and
  proving states on real screens. It owns `docs/project/design-system/README.md`.
- **Modelling work** establishes `docs/project/model.md` only when the first accepted slice needs
  entities, storage, tenancy, access, or coordination decisions.
- **Slice-definition work** follows `docs/project/slices/README.md`, creates behavioural facts, and
  turns the identity constraints into testable delivery work.

## Verify

Before handoff, check that another agent can answer from the two identity documents:

- Who is the first person, in what setting and on what device?
- What first outcome matters to them?
- Which terms, anti-goals, and non-goals constrain the product?
- Which template capabilities remain and which are deferred?
- What are the first user and applicable admin experiences?
- Which destinations does the high-level navigation model need, and why?
- What styling direction and decision filter guide later work?
- What is the next foundation slice and immediate possible expansion dimension?

If any answer is unknown, record it plainly as an open question; do not fill it with a model,
design-system, or implementation decision.
