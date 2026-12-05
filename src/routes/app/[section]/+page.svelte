<script lang="ts">
	import { PlaceholderPage } from '$lib/modules/workspace/client';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
</script>

<PlaceholderPage
	title={data.title}
	description={`A generated placeholder for the ${data.title.toLowerCase()} area of this product.`}
/>
