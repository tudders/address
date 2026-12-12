<script lang="ts">
	import { AgentDirectory } from '$lib/modules/agents/client';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();
</script>

<svelte:head><title>Agents</title></svelte:head>

<AgentDirectory
	agents={data.agents}
	message={form?.message}
	messageFailed={Boolean(form?.failed)}
	canBirth={data.canBirth}
/>
