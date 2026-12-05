<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { settingsSections } from '../domain/settings-sections';
	import type { Snippet } from 'svelte';

	let { children }: { children: Snippet } = $props();

	const current = $derived(
		settingsSections.find((section) => page.url.pathname.startsWith(section.href))
	);
</script>

<div class="space-y-8">
	<header class="space-y-1">
		<h1 class="text-3xl font-semibold tracking-tight">Settings</h1>
		<p class="text-muted-foreground">
			{current?.description ?? 'How this organisation is set up.'}
		</p>
	</header>

	<div class="grid gap-8 lg:grid-cols-[12rem_minmax(0,1fr)]">
		<nav aria-label="Settings" class="lg:sticky lg:top-24 lg:self-start">
			<ul class="flex gap-1 overflow-x-auto lg:flex-col lg:overflow-visible">
				{#each settingsSections as section (section.href)}
					{@const active = page.url.pathname.startsWith(section.href)}
					<li>
						<a
							href={resolve(section.href)}
							aria-current={active ? 'page' : undefined}
							class:bg-muted={active}
							class:font-medium={active}
							class="block rounded-lg px-3 py-2 text-sm whitespace-nowrap text-muted-foreground transition-colors hover:bg-muted aria-[current=page]:text-foreground"
						>
							{section.label}
						</a>
					</li>
				{/each}
			</ul>
		</nav>

		<div class="min-w-0">{@render children()}</div>
	</div>
</div>
