<script lang="ts">
	import { AgentHomeView } from '$lib/modules/agents/client';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
</script>

<svelte:head><title>{data.listing.name} · Agents</title></svelte:head>

<AgentHomeView
	listing={data.listing}
	profile={data.profile}
	messages={data.messages}
	inbox={data.inbox}
	hook={data.hook}
	hookUrl={data.hookUrl}
	emailDomain={data.emailDomain}
	addresses={data.addresses}
	trail={data.trail}
/>
