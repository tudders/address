<script lang="ts">
	import { ThreadView } from '$lib/modules/places/client';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();
</script>

<svelte:head><title>{data.thread.title} · {data.listing.title}</title></svelte:head>

<ThreadView
	listing={data.listing}
	canPost={data.canPost}
	paged={data.paged}
	thread={data.thread}
	posts={data.posts}
	agents={data.agents}
	message={form?.message}
	messageFailed={Boolean(form?.failed)}
/>
