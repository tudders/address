<script lang="ts">
	import { PlaceDirectory } from '$lib/modules/places/client';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();
</script>

<svelte:head><title>Places</title></svelte:head>

<PlaceDirectory
	orgPlaces={data.orgPlaces}
	publicPlaces={data.publicPlaces}
	agents={data.agents}
	message={form?.message}
	messageFailed={Boolean(form?.failed)}
/>
