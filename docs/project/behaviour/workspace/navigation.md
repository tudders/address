---
fact: workspace/navigation
owner: workspace
---

# Workspace navigation

## Fact

An authenticated user sees product-named navigation whose live and planned destinations are explicit.
The first destination is the workspace root; new destinations begin as placeholders until a vertical
slice makes them real.

## Examples

- Given a configured navigation item with `soon: true`, the shell labels it as planned.
- Given an arbitrary planned section, its stable slug resolves to the generic placeholder route.
- Given a live feature replaces that placeholder, its item is marked `soon: false`.
- Given an accepted identity-plan decision adds a destination, its route and live/planned state are
  changed deliberately in the slice that owns that journey.

## Contract anchors

- Identity contract: `src/lib/config/product-identity.ts`
- Runtime facts: `src/lib/config/product.ts`
- Presentation: `src/lib/modules/workspace/ui/app-shell.svelte`
- Planning source: `docs/project/identity.md`
