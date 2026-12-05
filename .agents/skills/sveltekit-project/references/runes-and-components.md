# Runes and component patterns

## Which rune

| Need                       | Use                     | Notes                                        |
| -------------------------- | ----------------------- | -------------------------------------------- |
| Mutable state              | `$state()`              | Objects/arrays are deeply reactive proxies   |
| Computed value             | `const x = $derived(…)` | `const` makes it read-only; prefer that      |
| Multi-line computation     | `$derived.by(() => …)`  |                                              |
| Large immutable data       | `$state.raw()`          | Skips proxy overhead; replace, don't mutate  |
| Plain value out of a proxy | `$state.snapshot()`     | Before `JSON.stringify`, `postMessage`, logs |
| Side effect                | `$effect()`             | Escape hatch — see hierarchy below           |
| Measure DOM before update  | `$effect.pre()`         |                                              |
| Props                      | `$props()`              | Always type with a `Props` interface         |
| Two-way bindable prop      | `$bindable()`           | Only when the parent must write the value    |

Runes must sit at component top level or as class fields (`count = $state(0)` in a
`*.svelte.ts` class). They cannot be created inside plain functions.

## $effect hierarchy

Before writing `$effect`, walk this list and take the first fit:

1. **Event handler** — side effect of a user action belongs in the handler, not in a reaction.
2. **`$derived`** — anything computable from other state. Never `$effect`-assign into `$state`.
3. **`{@attach}`** — DOM element wiring and third-party libs; re-runs when its argument changes
   (unlike `use:`), returns a cleanup function, passes through components via prop spread.
4. **`$effect`** — what remains: subscriptions, intervals, `document.title`, analytics. Return a
   cleanup function. Effects never run during SSR.

Two linked inputs (e.g. unit conversion) are `oninput` handlers updating both states — not a pair
of effects syncing each other.

## Reactivity gotchas

- **Optional chaining hides dependencies**: in `$effect(() => particles?.update(scheme))`, when
  `particles` is nullish, `scheme` is never read and the effect will not re-run on `scheme`
  changes. Read dependencies unconditionally first.
- **Infinite loops**: an effect that writes state it reads re-triggers itself. Restructure, or
  read via `untrack(() => value)` from `svelte` when you genuinely need a non-tracking read.
- **Destructuring kills reactivity**: `const { user } = data` is a static snapshot. Keep
  `data.user` accesses live in the template, or wrap in `$derived`.
- **Deep reactivity works**: `items.push(x)` and `user.profile.name = 'Bo'` trigger updates.
  Don't reach for immutable-spread patterns out of React habit.
- Plain `let x = 0` is not reactive in runes mode; the compiler will not warn you when it is only
  read from the template.

## Props and bindable

```svelte
<script lang="ts">
	import type { Snippet } from 'svelte';

	interface Props {
		name: string;
		count?: number; // optional with default
		checked?: boolean; // bindable → optional in the interface
		onSave?: (data: FormData) => void;
		children: Snippet;
		row?: Snippet<[{ id: string }]>; // snippet with params
	}

	let { name, count = 0, checked = $bindable(false), onSave, children, row }: Props = $props();
</script>
```

- Decision: parent only reads → callback prop (`onChange`-style). Parent must also write →
  `$bindable()`. Default to callbacks; bindable is the exception.
- Never mutate a non-bindable prop.
- Give `$bindable()` an explicit default.
- Rest props: `let { class: className, ...rest } = $props()` then spread `{...rest}` on the
  element — required for attachments to pass through wrapper components.
- Deep prop drilling → `setContext`/`getContext` with a getter-based object so reads stay
  reactive.

## Snippets (slots are gone)

- Default content: declare `children: Snippet` and render `{@render children()}` — `{children}`
  renders `[object Object]`.
- Named sections are snippet-typed props: caller provides `{#snippet header()}…{/snippet}`,
  component renders `{@render header?.()}` (always optional-chain optional snippets).
- Slot props become snippet parameters: `{@render children(item, i)}`.
- Snippets are values: define once, reuse in `{#each}`, pass as props.
- Nested-interactive trap: a headless trigger (e.g. bits-ui `Dialog.Trigger`) renders a
  `<button>`; putting a `<Button>` inside nests buttons and breaks hydration. Use the `child`
  snippet to delegate props to your own element:

```svelte
<Dialog.Trigger>
	{#snippet child({ props })}
		<Button {...props}>Open</Button>
	{/snippet}
</Dialog.Trigger>
```

## Template directives

| Directive   | Purpose                                         |
| ----------- | ----------------------------------------------- |
| `{@attach}` | Element lifecycle/third-party wiring (reactive) |
| `{@render}` | Render snippets                                 |
| `{@const}`  | Local constant inside a block                   |
| `{@html}`   | Raw HTML — only for sanitized/trusted content   |

Prefer `{@attach}` over `use:` actions; convert legacy actions with `fromAction` from
`svelte/attachments`.
