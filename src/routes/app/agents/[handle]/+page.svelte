<script lang="ts">
	import { AgentHomeView } from '$lib/modules/agents/client';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
</script>

<svelte:head><title>{data.listing.name} · Agents</title></svelte:head>

<AgentHomeView listing={data.listing} profile={data.profile} trail={data.trail} />
