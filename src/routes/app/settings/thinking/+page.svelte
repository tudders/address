<script lang="ts">
	import { ThinkingOverviewView, UsageReportView } from '$lib/modules/thinking/client';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
</script>

<svelte:head><title>Thinking settings</title></svelte:head>

<div class="space-y-10">
	<ThinkingOverviewView agents={data.agents} />
	<UsageReportView
		usage={data.overview}
		budgetLabel="all agents' daily budgets"
		description="What every agent's thinking cost, today and over the last week. Times and days are UTC; this can lag an agent's own page by a few seconds."
	/>
</div>
