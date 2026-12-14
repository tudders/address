<script lang="ts">
	import { resolve } from '$app/paths';
	import { AgentHomeView } from '$lib/modules/agents/client';
	import { TriangleAlert } from '@lucide/svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
</script>

<svelte:head><title>{data.agent.name} · Agents</title></svelte:head>

<!-- Keyed by agent: each agent has its own sections and its own live socket. -->
{#key data.agent.agentId}
	<!-- No model key is impossible to miss (models stage 1). Nothing shows while it loads, or once a key is chosen. -->
	{#await data.modelKey then key}
		{#if key && !key.chosen}
			<div
				class="mb-6 flex items-start gap-3 rounded-lg border border-primary/50 bg-primary/10 p-4 text-sm"
				role="status"
				data-testid="model-key-banner"
			>
				<TriangleAlert class="mt-0.5 size-4 shrink-0 text-accent-foreground" aria-hidden="true" />
				<p>
					<span class="font-medium">{data.agent.name} can't think yet:</span>
					{#if key.connected}
						<a
							href={resolve('/app/agents/[agent]/thinking', { agent: data.agent.agentId })}
							class="font-medium underline underline-offset-4">choose a model key</a
						>
					{:else}
						<a href={resolve('/app/integrations')} class="font-medium underline underline-offset-4"
							>Connect a model provider</a
						>
					{/if}
				</p>
			</div>
		{/if}
	{/await}
	<AgentHomeView
		agent={data.agent}
		profile={data.profile}
		messages={data.messages}
		inbox={data.inbox}
		hooks={data.hooks}
		emailDomain={data.emailDomain}
		addresses={data.addresses}
		trail={data.trail}
		approvals={data.approvals}
		canManage={data.canManage}
		modelKey={data.modelKey}
	/>
{/key}
