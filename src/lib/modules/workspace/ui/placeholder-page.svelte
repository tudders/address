<script lang="ts">
	import {
		Card,
		CardContent,
		CardDescription,
		CardHeader,
		CardTitle
	} from '$lib/components/ui/card';
	import { Construction } from '@lucide/svelte';
	let { title, description }: { title: string; description: string } = $props();
</script>

<svelte:head><title>{title}</title></svelte:head>
<div class="space-y-6">
	<div>
		<p class="text-sm font-medium text-muted-foreground">Placeholder route</p>
		<h1 class="mt-1 text-3xl font-semibold tracking-tight">{title}</h1>
		<p class="mt-2 max-w-2xl text-muted-foreground">{description}</p>
	</div>
	<Card class="border-dashed">
		<CardHeader>
			<div class="mb-4 grid size-11 place-items-center rounded-xl bg-muted">
				<Construction class="size-5" aria-hidden="true" />
			</div>
			<CardTitle>Ready for the first vertical slice</CardTitle>
			<CardDescription
				>Replace this page when an accepted vertical slice defines its user outcome and
				functionality.</CardDescription
			>
		</CardHeader>
		<CardContent><div class="h-32 rounded-lg bg-muted/70"></div></CardContent>
	</Card>
</div>
