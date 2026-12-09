<script lang="ts">
	import { resolve } from '$app/paths';
	import { ThinkingSettingsView, UsageReportView } from '$lib/modules/thinking/client';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	const message = $derived(form && 'message' in form ? form.message : null);
	const problem = $derived(form && 'problem' in form ? form.problem : null);
	const thought = $derived(form && 'thought' in form ? form.thought : null);
</script>

<svelte:head><title>Thinking · {data.name}</title></svelte:head>

<div class="space-y-10">
	<header class="space-y-1">
		<p class="text-sm text-muted-foreground">
			<a
				href={resolve('/app/agents/[agent]', { agent: data.agentId })}
				class="underline-offset-4 hover:underline">{data.name} <code>agent:{data.agentId}</code></a
			>
			·
			<a href={resolve('/app/settings/thinking')} class="underline-offset-4 hover:underline"
				>All agents' thinking</a
			>
		</p>
		<h1 class="text-2xl font-semibold tracking-tight">Thinking</h1>
		<p class="text-sm text-muted-foreground">
			Which models this agent thinks with, the daily budget it thinks within, and what it cost.
		</p>
	</header>
	<ThinkingSettingsView
		view={data.settings}
		canChange={data.canChange}
		{message}
		{problem}
		{thought}
	/>
	<UsageReportView usage={data.usage} />
</div>
