<script lang="ts">
	import { Button } from '$lib/components/ui/button';
	import {
		THEME_STORAGE_KEY,
		oppositeTheme,
		parseStoredTheme,
		resolveTheme,
		type Theme
	} from '$lib/shared/theme';
	import { Moon, Sun } from '@lucide/svelte';

	let { class: className }: { class?: string } = $props();

	// The pre-paint script in app.html has already applied the class; read it back rather than
	// re-resolving so the button can never disagree with the page.
	let theme = $state<Theme>('light');

	function readStored(): Theme | null {
		try {
			return parseStoredTheme(localStorage.getItem(THEME_STORAGE_KEY));
		} catch {
			return null;
		}
	}

	function apply(next: Theme) {
		theme = next;
		document.documentElement.classList.toggle('dark', next === 'dark');
	}

	$effect(() => {
		theme = document.documentElement.classList.contains('dark') ? 'dark' : 'light';
		// Until the reader chooses, keep following the OS as it changes (e.g. a scheduled dark mode).
		const media = window.matchMedia('(prefers-color-scheme: dark)');
		const follow = (event: MediaQueryListEvent) => {
			if (readStored() === null) apply(resolveTheme(null, event.matches));
		};
		media.addEventListener('change', follow);
		return () => media.removeEventListener('change', follow);
	});

	function toggle() {
		const next = oppositeTheme(theme);
		apply(next);
		try {
			localStorage.setItem(THEME_STORAGE_KEY, next);
		} catch {
			// Private mode or blocked storage: the switch still holds for this page view.
		}
	}
</script>

<!-- Both icons render and CSS picks one, so the server-rendered button is already correct. -->
<Button
	variant="ghost"
	size="icon"
	class={className}
	aria-pressed={theme === 'dark'}
	onclick={toggle}
>
	<Sun class="dark:hidden" aria-hidden="true" />
	<Moon class="hidden dark:block" aria-hidden="true" />
	<span class="sr-only">Dark mode</span>
</Button>
