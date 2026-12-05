<script lang="ts">
	import { DeliveryLog } from '$lib/modules/webhooks/client';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
</script>

<svelte:head><title>Webhook deliveries</title></svelte:head>

<DeliveryLog deliveries={data.deliveries} bindingsAvailable={data.bindingsAvailable} />
