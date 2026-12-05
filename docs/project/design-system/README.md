# Design system

The design system turns product behaviour into a coherent, accessible interface. It is guided by the
project purpose, applies across bounded contexts, and does not own business rules.

## Principles

1. **Clarity before decoration.** Make the primary action, current state, and consequence obvious.
2. **Quiet confidence.** Prefer restrained surfaces, strong hierarchy, and deliberate emphasis.
3. **Semantic consistency.** The same visual role means the same thing across modules.
4. **States are part of the feature.** Design narrow, desktop, hover, focus, disabled, loading, empty,
   success, and error states where applicable.
5. **Accessible by construction.** Preserve labels, keyboard operation, visible focus, contrast,
   reduced motion, and useful announcements.

## Implementation authority

- `src/routes/layout.css` owns semantic colour, radius, and typography tokens.
- `src/lib/components/ui/**` owns reusable UI primitives.
- `src/lib/modules/<context>/ui/**` owns business presentation and reusable product patterns.
- `src/routes/**` composes module UI and must not become a second component library.

Consume semantic utilities such as `bg-background`, `text-muted-foreground`, and `border-border` in
shared primitives and product patterns. A distinctive marketing surface may use a local palette, but
repeated visual roles must be promoted to semantic tokens instead of copied as raw colours.

## Adding or changing UI

1. Read the applicable behavioural fact: identify what the user must understand or do.
2. Reuse an owned primitive before adding another one.
3. Keep product-specific composition in the owning module's `ui` layer.
4. Add a semantic token when a new visual role repeats; do not name tokens after a literal colour.
5. Exercise the applicable interaction states in a real browser.

The `shadcn-tailwind` skill contains the repository-specific component and token workflow. Use the
identity plan's loose design direction as an input when creating or extending this system during
styling work.
