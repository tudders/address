---
name: shadcn-tailwind
description: Build or refine interfaces with shadcn-svelte and Tailwind CSS v4 in this repository. Use for UI components, design tokens, responsive layouts, accessibility, and visual consistency.
---

# shadcn-svelte and Tailwind

Treat `src/routes/layout.css` as the token source and `src/lib/components/ui/**` as owned component code.

1. Reuse an existing UI component before creating a new primitive.
2. Add new registry components with `bun x shadcn-svelte add <component> -y`.
3. Consume semantic classes such as `bg-background`, `text-muted-foreground`, and `border-border`; avoid raw product colors in reusable components.
4. Keep page-specific composition near its route and shared product patterns under `src/lib/components`.
5. Preserve focus visibility, labels, keyboard behavior, reduced-motion expectations, and meaningful empty/error/loading states.
6. Check narrow mobile, desktop, hover, focus, disabled, error, and loading states in a real browser.

Do not overwrite customized registry components without reviewing the diff.
