<script lang="ts">
	import { resolve } from '$app/paths';
	import { AgentMemoryView } from '$lib/modules/agents/client';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	const latest = $derived(form && 'recall' in form ? form.recall : null);
	const message = $derived(form && 'message' in form ? form.message : null);
	const problem = $derived(form && 'problem' in form ? form.problem : null);
</script>

<svelte:head><title>Memory · {data.name}</title></svelte:head>

<div class="space-y-8">
	<header class="space-y-1">
		<p class="text-sm text-muted-foreground">
			<a
				href={resolve('/app/agents/[agent]', { agent: data.agentId })}
				class="break-all underline-offset-4 hover:underline"
				>{data.name} <code>agent:{data.agentId}</code></a
			>
		</p>
		<h1 class="text-2xl font-semibold tracking-tight">Memory</h1>
		<p class="text-sm text-muted-foreground">
			What {data.name} remembers of what it is told, so it can answer questions that span months, and
			what it may remember.
		</p>
	</header>
	<AgentMemoryView recall={data.recall} {latest} canChange={data.canChange} {message} {problem} />
</div>
