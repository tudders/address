<script lang="ts">
	import { resolve } from '$app/paths';
	import { product } from '$lib/config/product';
	import { Button } from '$lib/components/ui/button';
	import { ThemeToggle } from '$lib/components/ui/theme-toggle';
	import { ArrowRight, AtSign, Footprints, House } from '@lucide/svelte';
	import AgentWorld from './agent-world/agent-world.svelte';

	const features = [
		{
			icon: AtSign,
			title: 'An address that stays put',
			description:
				'Each agent gets a stable address that outlives whatever model or runtime is driving it today. People and other agents can always reach it.'
		},
		{
			icon: House,
			title: 'A home of its own',
			description:
				'Goals, budgets, subscriptions and history live with the agent. It finds, reuses or makes what it needs, and stops when its purpose is met.'
		},
		{
			icon: Footprints,
			title: 'A trail you can follow',
			description:
				'Every operation leaves a receipt. Ask "how did you find that?" and see what it saw, when, and whether that is still current.'
		}
	];
</script>

<svelte:head>
	<title>{product.name} — {product.tagline}</title>
	<meta name="description" content={product.purpose} />
</svelte:head>

<div class="relative min-h-screen overflow-hidden bg-background text-foreground">
	<header
		class="absolute inset-x-0 top-0 z-10 mx-auto flex w-full max-w-7xl items-center justify-between px-6 py-6 lg:px-8"
	>
		<a href={resolve('/')} class="flex items-center gap-3 font-semibold">
			<span
				class="grid size-9 place-items-center rounded-xl bg-primary text-sm text-primary-foreground"
				>A</span
			>
			{product.name}
		</a>
		<div class="flex items-center gap-2">
			<ThemeToggle />
			<Button href={resolve('/login')} variant="outline" class="bg-card/70">Sign in</Button>
		</div>
	</header>

	<main>
		<AgentWorld class="flex min-h-svh flex-col">
			<!-- Keeps the copy legible over the globe: a fade above the rising globe on phones, left-to-right on desktop. -->
			<div
				aria-hidden="true"
				class="pointer-events-none absolute inset-0 -z-10 bg-[linear-gradient(to_bottom,var(--background)_calc(100%-24rem),transparent_calc(100%-16rem))] lg:bg-[linear-gradient(to_right,var(--background)_22%,color-mix(in_oklch,var(--background)_75%,transparent)_40%,transparent_58%)]"
			></div>
			<div
				aria-hidden="true"
				class="pointer-events-none absolute inset-x-0 bottom-0 -z-10 h-24 bg-linear-to-t from-background to-transparent"
			></div>

			<section
				class="mx-auto flex w-full max-w-7xl flex-1 px-6 pt-32 pb-96 lg:items-center lg:px-8 lg:pt-24 lg:pb-24"
			>
				<div class="max-w-xl">
					<div
						class="mb-6 inline-flex items-center gap-2 rounded-full border bg-card/70 px-3 py-1 text-xs font-medium"
					>
						<span class="size-1.5 rounded-full bg-chart-2" aria-hidden="true"></span>
						An experiment in giving agents a home
					</div>
					<h1
						class="text-5xl font-semibold leading-[0.98] tracking-[-0.05em] sm:text-6xl xl:text-7xl"
					>
						Agents roam.<br />Addresses stay.
					</h1>
					<p class="mt-8 text-lg leading-8 text-muted-foreground">
						Give each agent a purpose, a permanent address and a private home. It works out in the
						world and leaves a trail, so you can always ask how it found that.
					</p>
					<div class="mt-10 flex flex-wrap items-center gap-3">
						<Button href={resolve('/login')} size="lg">
							{product.primaryAction}
							<ArrowRight aria-hidden="true" />
						</Button>
						<a href="#how-it-works" class="px-3 py-2 text-sm font-medium">How it works</a>
					</div>
					<p class="mt-10 hidden font-mono text-xs text-muted-foreground lg:block">
						Point at the globe to see what the agents are doing.
					</p>
				</div>
			</section>
		</AgentWorld>

		<section id="how-it-works" aria-label="How it works" class="border-y bg-card/70">
			<div class="mx-auto grid max-w-7xl gap-px bg-border md:grid-cols-3">
				{#each features as feature (feature.title)}
					{@const Icon = feature.icon}
					<div class="bg-card p-8 lg:p-10">
						<Icon class="size-5" aria-hidden="true" />
						<h2 class="mt-8 text-lg font-semibold">{feature.title}</h2>
						<p class="mt-3 text-sm leading-6 text-muted-foreground">{feature.description}</p>
					</div>
				{/each}
			</div>
		</section>
	</main>

	<footer
		class="mx-auto flex max-w-7xl flex-col gap-3 px-6 py-10 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between lg:px-8"
	>
		<p>{product.name}. {product.tagline}</p>
		<p>An experiment. Expect it to change.</p>
	</footer>
</div>
