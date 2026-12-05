<script lang="ts">
	import {
		Card,
		CardContent,
		CardDescription,
		CardHeader,
		CardTitle
	} from '$lib/components/ui/card';
	import { product } from '$lib/config/product';
	import { ArrowUpRight, Blocks, Cloud, WandSparkles } from '@lucide/svelte';

	const nextSteps = [
		{
			icon: WandSparkles,
			title: 'Give it identity',
			description:
				'Run the guided prompt to change the name, purpose, audience, action, and navigation.'
		},
		{
			icon: Blocks,
			title: 'Build the first slice',
			description: 'Start with one real workflow across UI, server logic, D1, and tests.'
		},
		{
			icon: Cloud,
			title: 'Ship on Workers',
			description: 'Create the Cloudflare resources, add secrets, apply migrations, and deploy.'
		}
	];
</script>

<svelte:head><title>Workspace — {product.name}</title></svelte:head>

<div class="space-y-8">
	<div>
		<p class="text-sm font-medium text-muted-foreground">Authenticated home</p>
		<h1 class="mt-1 text-3xl font-semibold tracking-tight">Your product starts here.</h1>
		<p class="mt-2 max-w-2xl text-muted-foreground">
			This dashboard proves the protected shell, session hydration, navigation, and route boundary.
			Replace its placeholders one vertical slice at a time.
		</p>
	</div>

	<div class="grid gap-4 md:grid-cols-3">
		{#each nextSteps as nextStep (nextStep.title)}
			{@const Icon = nextStep.icon}
			<Card>
				<CardHeader>
					<Icon class="size-5" aria-hidden="true" />
					<CardTitle class="pt-5">{nextStep.title}</CardTitle>
					<CardDescription>{nextStep.description}</CardDescription>
				</CardHeader>
				<CardContent
					><ArrowUpRight class="size-4 text-muted-foreground" aria-hidden="true" /></CardContent
				>
			</Card>
		{/each}
	</div>
</div>
