# Project purpose

## Purpose

Starter Culture makes it possible for a small team to begin a focused Cloudflare product with its
intent, boundaries, observable behaviour, and delivery path already connected.

## People

It is for small product teams that value product quality, operational clarity, replaceable
infrastructure, and momentum more than a large collection of disconnected starter features.

## Desired outcomes

- A team names the user and outcome before adding product code.
- New behaviour arrives as the smallest complete vertical slice in the bounded context that owns it.
- Product language remains independent of framework and vendor terminology.
- User-facing work follows one design system and includes meaningful interaction states.
- Another developer can trace a feature from purpose and examples to types, implementation, and
  proof.

## Principles

1. **Product language first.** Name the user-visible fact before choosing its mechanism.
2. **Observable behaviour over speculative flexibility.** Build and prove the next real slice.
3. **Boundaries should make change cheaper.** Vendors and runtime details stay behind product-owned
   interfaces.
4. **Design is part of behaviour.** Clarity, accessibility, feedback, and visual hierarchy are
   acceptance concerns.
5. **Keep truth close to its owner.** Behaviour mirrors bounded contexts; types and tests remain with
   the code they govern.

## Non-goals

- Choosing the adopting product's market, workflows, or brand on its behalf.
- Becoming a universal abstraction over every Cloudflare or SvelteKit feature.
- Adding infrastructure, integrations, or UI primitives without an identified product need.
- Treating generated navigation or placeholder screens as completed product capabilities.

## Decision filter

Prefer a change when it makes a desired outcome more explicit, delivers an observable fact, or
reduces coupling without hiding product language. Reject or defer it when it adds machinery without
one of those effects.

Runtime name, tagline, audience, primary action, and navigation live in
`src/lib/config/product.ts`. That configuration presents this purpose; it does not replace this
document.
