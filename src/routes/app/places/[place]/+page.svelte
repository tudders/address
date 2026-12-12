<script lang="ts">
	import { PlaceView } from '$lib/modules/places/client';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();
</script>

<svelte:head><title>{data.listing.title} · Places</title></svelte:head>

<PlaceView
	listing={data.listing}
	canPost={data.canPost}
	paged={data.paged}
	profile={data.profile}
	threads={data.threads}
	receipts={data.receipts}
	agents={data.agents}
	message={form?.message}
	messageFailed={Boolean(form?.failed)}
/>
