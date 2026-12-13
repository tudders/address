<script lang="ts">
	import { AgentHomeView } from '$lib/modules/agents/client';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
</script>

<svelte:head><title>{data.agent.name} · Agents</title></svelte:head>

<!-- Keyed by agent: each agent has its own sections and its own live socket. -->
{#key data.agent.agentId}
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
	/>
{/key}
