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

## Palette and themes

- The palette source is [`docs/design.md`](../../design.md) (tweakcn export): gold `primary`/`ring`,
  charcoal `secondary` (cream in dark), near-white neutral `accent`, navy `foreground`, flat
  (zero-opacity) shadows and a 1.3rem radius. `layout.css` carries it with a few lightness
  adjustments for WCAG AA, each commented against the export value. Gold is too light for white
  text, so text on gold is navy, and gold used as text on light surfaces is a darker gold.
- Light and dark are token sets on `:root` and `.dark`. Components never branch on theme; use
  semantic utilities and let the tokens swap. Reach for a `dark:` variant only for a deliberate
  per-theme difference, never to fix a colour that should have been a token.
- `<ThemeToggle>` (`$lib/components/ui/theme-toggle`) stores an explicit choice under
  `address-theme`; with no choice the OS preference applies. The pre-paint script in `src/app.html`
  applies `.dark` before first paint and mirrors `src/lib/shared/theme.ts`. Without JavaScript the
  page renders light.

## Adding or changing UI

1. Read the applicable behavioural fact: identify what the user must understand or do.
2. Reuse an owned primitive before adding another one.
3. Keep product-specific composition in the owning module's `ui` layer.
4. Add a semantic token when a new visual role repeats; do not name tokens after a literal colour.
5. Exercise the applicable interaction states in a real browser.

The `shadcn-tailwind` skill contains the repository-specific component and token workflow. Use the
identity plan's loose design direction as an input when creating or extending this system during
styling work.
