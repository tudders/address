<script lang="ts">
	import { IntegrationCatalog } from '$lib/modules/integrations/client';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();
</script>

<svelte:head><title>Integrations</title></svelte:head>

<IntegrationCatalog
	providers={data.providers}
	connections={data.connections}
	storageReady={data.storageReady}
	message={form?.message ?? data.notice ?? data.problem}
	messageFailed={Boolean(form?.failed) || Boolean(data.problem)}
/>
